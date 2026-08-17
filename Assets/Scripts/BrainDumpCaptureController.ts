/**
 * BrainDumpCaptureController — Stage 1 capture loop (no visuals).
 *
 * Pinch (either hand) starts an ASR capture session; a second pinch ends it.
 * The finalized transcript is sent to OpenAI chat completions (JSON mode,
 * via RemoteServiceGateway) and the strict-JSON result
 * {title, summary, category} is parsed defensively and logged.
 *
 * APIs verified against local source:
 * - AsrModule:            Support/StudioLib.d.ts:6808 / :27193
 * - OpenAI.chatCompletions: RemoteServiceGateway.lspkg/HostedExternal/OpenAI.ts:45
 * - BaseHand.onPinchDown:   SpectaclesInteractionKit.lspkg/Providers/HandInputData/BaseHand.ts:31
 *
 * Editor note (specs-interaction-recipes §2): raw HandInputData pinch events
 * do NOT fire in Lens Studio preview — use the BrainDumpButtonUI capture
 * button (mouse-clickable in the Interactive preview) to toggle capture.
 */

import { HandInputData } from "SpectaclesInteractionKit.lspkg/Providers/HandInputData/HandInputData";
import { InteractionManager } from "SpectaclesInteractionKit.lspkg/Core/InteractionManager/InteractionManager";
import { InteractorInputType } from "SpectaclesInteractionKit.lspkg/Core/Interactor/Interactor";
import Event, { PublicApi } from "SpectaclesInteractionKit.lspkg/Utils/Event";
import { OpenAI } from "RemoteServiceGateway.lspkg/HostedExternal/OpenAI";
import { OpenAITypes } from "RemoteServiceGateway.lspkg/HostedExternal/OpenAITypes";
import {
  BrainDumpResult,
  buildCorrectivePrompt,
  buildSystemPrompt,
  parseBrainDump,
} from "./BrainDumpParser";
import { Categories } from "./BrainDumpCategories";

export type CaptureState = "idle" | "capturing" | "processing";

const TAG = "[BrainDump]";

@component
export class BrainDumpCaptureController extends BaseScriptComponent {
  // Tuning constants — kept in code per project convention (no @input needed).
  private static readonly SILENCE_UNTIL_TERMINATION_MS = 1000;
  private static readonly PINCH_DEBOUNCE_S = 0.6;
  private static readonly MODEL = "gpt-4o-mini";

  private asrModule: AsrModule = require("LensStudio:AsrModule");

  private state: CaptureState = "idle";

  /** Read-only view for UI modules (e.g. to avoid mic conflicts). */
  get currentState(): CaptureState {
    return this.state;
  }

  // UI modules subscribe to mirror the capture state (e.g. the capture button).
  private _onStateChanged = new Event<CaptureState>();
  get onStateChanged(): PublicApi<CaptureState> {
    return this._onStateChanged.publicApi();
  }

  /** External toggle entry point (UI button, tests). Same path as a pinch. */
  toggle(source: string): void {
    this.onToggle(source);
  }

  private setState(next: CaptureState): void {
    if (this.state === next) {
      return;
    }
    this.state = next;
    this._onStateChanged.invoke(next);
  }

  // Live-feedback events for UI: the transcript as it accumulates, the parsed
  // result, and user-facing failure messages.
  private _onTranscriptChanged = new Event<string>();
  get onTranscriptChanged(): PublicApi<string> {
    return this._onTranscriptChanged.publicApi();
  }

  private _onResult = new Event<BrainDumpResult>();
  get onResult(): PublicApi<BrainDumpResult> {
    return this._onResult.publicApi();
  }

  private _onFailure = new Event<string>();
  get onFailure(): PublicApi<string> {
    return this._onFailure.publicApi();
  }

  // The AI's category is a RECOMMENDATION — the note stays pending until the
  // user accepts it (capture button / OK button / new capture) or files it
  // elsewhere by selecting a category row. onNoteCommitted carries the final
  // note.
  private pendingResult: BrainDumpResult | null = null;

  // The user's current selection in the category list (null = keep the AI's
  // recommendation). Both the OK button and the capture-button "✓ File"
  // accept commit whatever this holds, so the two paths can't diverge.
  private pendingChoice: string | null = null;

  private _onNoteCommitted = new Event<BrainDumpResult>();
  get onNoteCommitted(): PublicApi<BrainDumpResult> {
    return this._onNoteCommitted.publicApi();
  }

  // Fires when the pending-note category selection changes (list row tap) so
  // UI surfaces (capture-button label) can mirror it.
  private _onPendingChoiceChanged = new Event<string>();
  get onPendingChoiceChanged(): PublicApi<string> {
    return this._onPendingChoiceChanged.publicApi();
  }

  get hasPendingNote(): boolean {
    return this.pendingResult !== null;
  }

  get pendingCategory(): string | null {
    if (!this.pendingResult) {
      return null;
    }
    return this.pendingChoice ?? this.pendingResult.category;
  }

  /**
   * Record the user's category selection for the pending note WITHOUT
   * committing. The next no-argument confirmPendingCategory() (OK button or
   * capture-button accept) files under this choice.
   */
  setPendingCategoryChoice(name: string): void {
    if (!this.pendingResult) {
      return;
    }
    const normalized = name.trim().toLowerCase();
    if (normalized.length === 0) {
      return;
    }
    this.pendingChoice = normalized;
    this._onPendingChoiceChanged.invoke(normalized);
  }

  /** Commit the pending note — under `category` if given, else the selected
   *  choice, else as recommended. */
  confirmPendingCategory(category?: string): void {
    if (!this.pendingResult) {
      return;
    }
    const requested =
      category && category.trim().length > 0
        ? category.trim().toLowerCase()
        : (this.pendingChoice ?? this.pendingResult.category);
    // Fixed roster: anything off-roster remaps to the fallback (never lost).
    const finalCategory = Categories.resolve(requested);
    if (finalCategory !== requested) {
      print(
        TAG +
          " unknown category '" +
          requested +
          "' remapped to '" +
          finalCategory +
          "' (fixed roster)"
      );
    }
    const committed: BrainDumpResult = {
      title: this.pendingResult.title,
      summary: this.pendingResult.summary,
      category: finalCategory,
    };
    this.pendingResult = null;
    this.pendingChoice = null;
    print(
      TAG +
        ' note filed: "' +
        committed.title +
        '" under ' +
        committed.category +
        (category ? " (user override)" : " (recommendation accepted)")
    );
    this._onNoteCommitted.invoke(committed);
  }

  /** Everything heard so far this session: finalized phrases + in-flight partial. */
  private currentTranscript(): string {
    const parts = this.finalizedPhrases.slice();
    if (this.lastPartial.trim().length > 0) {
      parts.push(this.lastPartial.trim());
    }
    return parts.join(" ").trim();
  }

  // Per-capture-session buffers. sessionId guards against late ASR events
  // arriving after a session was stopped.
  private sessionId = 0;
  private finalizedPhrases: string[] = [];
  private lastPartial = "";

  private lastToggleTime = -1000;

  // Categories browse mode (Stage 3.0): while browsing, capture toggles are
  // ignored entirely — the capture UI is hidden, and a free-space pinch must
  // not start an invisible recording session.
  private captureBlocked = false;

  /** BrainDumpButtonUI sets this while categories mode is open. */
  setCaptureBlocked(blocked: boolean): void {
    this.captureBlocked = blocked;
  }

  onAwake(): void {
    // Lifecycle events bind in onAwake; SIK subscriptions move to OnStartEvent
    // (init-order rule — specs-interaction-recipes §1).
    this.createEvent("OnStartEvent").bind(() => this.bindHands());
    this.createEvent("OnDestroyEvent").bind(() => {
      if (this.state === "capturing") {
        this.asrModule.stopTranscribing();
      }
    });
    // Editor testing now goes through the UI button (BrainDumpButtonUI) —
    // SIK buttons respond to mouse clicks in the Interactive preview, so the
    // old touch-anywhere editor mock was removed to avoid double toggles.
  }

  private bindHands(): void {
    const hands = HandInputData.getInstance();
    hands.getHand("left").onPinchDown.add(() => this.onRawPinch("left pinch"));
    hands.getHand("right").onPinchDown.add(() => this.onRawPinch("right pinch"));
    print(
      TAG +
        " ready — pinch (either hand) or press the capture button to start;" +
        " same again to end. In editor preview, click the button."
    );
  }

  /**
   * Raw pinch = capture toggle ONLY when the hand isn't using the UI —
   * otherwise every button pinch would also start/stop a capture.
   * API verified: InteractionManager.getInstance().getInteractorsByType
   * (Core/InteractionManager/InteractionManager.ts:22/97), Interactor
   * .currentInteractable (Core/Interactor/Interactor.ts:66).
   */
  private onRawPinch(source: string): void {
    if (this.pinchTargetsUI()) {
      return; // the pinch belongs to a button / list row / modal
    }
    this.onToggle(source);
  }

  private pinchTargetsUI(): boolean {
    try {
      const manager = InteractionManager.getInstance();
      const interactors = manager.getInteractorsByType(
        InteractorInputType.BothHands
      );
      for (const interactor of interactors) {
        if (interactor.currentInteractable !== null) {
          return true;
        }
      }
    } catch (err) {
      // If SIK internals shift, fail open (treat as free-space pinch).
    }
    return false;
  }

  private onToggle(source: string): void {
    if (this.captureBlocked) {
      print(TAG + " capture ignored — categories mode open (" + source + ")");
      return;
    }
    const now = getTime();
    if (now - this.lastToggleTime < BrainDumpCaptureController.PINCH_DEBOUNCE_S) {
      return; // debounce double-fires / simultaneous both-hand pinches
    }
    this.lastToggleTime = now;

    if (this.state === "idle") {
      this.startCapture(source);
    } else if (this.state === "capturing") {
      this.stopCapture(source);
    } else {
      print(TAG + " busy processing previous note — pinch ignored (" + source + ")");
    }
  }

  // ---------------------------------------------------------------- capture

  private startCapture(source: string): void {
    // A new capture auto-accepts the previous note's recommendation so
    // nothing is ever lost.
    if (this.pendingResult) {
      this.confirmPendingCategory();
    }
    this.sessionId++;
    const session = this.sessionId;
    this.finalizedPhrases = [];
    this.lastPartial = "";

    // Fresh options per session so event subscriptions don't accumulate.
    const options = AsrModule.AsrTranscriptionOptions.create();
    options.silenceUntilTerminationMs =
      BrainDumpCaptureController.SILENCE_UNTIL_TERMINATION_MS;
    options.mode = AsrModule.AsrMode.HighAccuracy;

    options.onTranscriptionUpdateEvent.add(
      (e: AsrModule.TranscriptionUpdateEvent) => {
        if (session !== this.sessionId || this.state !== "capturing") {
          return; // stale event from a stopped session
        }
        if (e.isFinal) {
          if (e.text.trim().length > 0) {
            this.finalizedPhrases.push(e.text.trim());
          }
          this.lastPartial = "";
          print(TAG + ' transcript (final): "' + e.text + '"');
        } else {
          this.lastPartial = e.text;
          print(TAG + ' transcript (interim): "' + e.text + '"');
        }
        this._onTranscriptChanged.invoke(this.currentTranscript());
      }
    );

    options.onTranscriptionErrorEvent.add((code: AsrModule.AsrStatusCode) => {
      if (session !== this.sessionId) {
        return;
      }
      let reason = "unknown (" + code + ")";
      if (code === AsrModule.AsrStatusCode.InternalError) {
        reason = "internal error";
      } else if (code === AsrModule.AsrStatusCode.Unauthenticated) {
        reason = "unauthenticated";
      } else if (code === AsrModule.AsrStatusCode.NoInternet) {
        reason = "no internet";
      }
      print(TAG + " ASR error: " + reason + " — capture aborted");
      this._onFailure.invoke("Speech error (" + reason + ") — try again");
      this.setState("idle");
    });

    this.setState("capturing");
    this.asrModule.startTranscribing(options);
    print(TAG + " capture started (" + source + ")");
  }

  private stopCapture(source: string): void {
    this.setState("processing");
    print(TAG + " capture ending (" + source + ") …");

    this.asrModule
      .stopTranscribing()
      .then(() => {
        const transcript = this.currentTranscript();
        print(TAG + ' capture ended — transcript: "' + transcript + '"');

        if (transcript.length === 0) {
          print(TAG + " nothing was transcribed — back to idle");
          this._onFailure.invoke("Nothing was heard — try again");
          this.setState("idle");
          return;
        }
        return this.classify(transcript);
      })
      .catch((err) => {
        print(TAG + " failed to stop ASR session: " + String(err));
        this.setState("idle");
      });
  }

  // ------------------------------------------------------------ AI pipeline

  /** Send the transcript to OpenAI (JSON mode); one corrective retry. */
  private async classify(transcript: string): Promise<void> {
    try {
      const messages: OpenAITypes.ChatCompletions.Message[] = [
        { role: "system", content: buildSystemPrompt(Categories.names()) },
        { role: "user", content: transcript },
      ];

      const first = await this.requestCompletion(messages);
      print(TAG + " AI raw output: " + first);
      const outcome = parseBrainDump(first);
      if (outcome.ok && outcome.value) {
        this.reportResult(outcome.value);
        return;
      }
      const firstError = outcome.error ?? "unknown parse error";

      print(TAG + " malformed AI output (" + firstError + ") — retrying once");
      const retryMessages: OpenAITypes.ChatCompletions.Message[] = [
        ...messages,
        { role: "assistant", content: first },
        { role: "user", content: buildCorrectivePrompt(firstError) },
      ];
      const second = await this.requestCompletion(retryMessages);
      print(TAG + " AI raw output (retry): " + second);
      const retryOutcome = parseBrainDump(second);
      if (retryOutcome.ok && retryOutcome.value) {
        this.reportResult(retryOutcome.value);
        return;
      }
      print(
        TAG +
          " ERROR: AI output still malformed after retry (" +
          (retryOutcome.error ?? "unknown parse error") +
          ") — note dropped gracefully"
      );
      this._onFailure.invoke("Couldn't summarize that — try again");
    } catch (err) {
      print(TAG + " ERROR: AI completion request failed: " + String(err));
      this._onFailure.invoke("Couldn't reach the summarizer — try again");
    } finally {
      this.setState("idle");
      print(TAG + " ready for next capture");
    }
  }

  private async requestCompletion(
    messages: OpenAITypes.ChatCompletions.Message[]
  ): Promise<string> {
    const request: OpenAITypes.ChatCompletions.Request = {
      model: BrainDumpCaptureController.MODEL,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: messages,
    };
    const response = await OpenAI.chatCompletions(request);
    const content =
      response &&
      response.choices &&
      response.choices.length > 0 &&
      response.choices[0].message
        ? response.choices[0].message.content
        : null;
    if (typeof content !== "string" || content.length === 0) {
      throw new Error("completion response had no message content");
    }
    return content;
  }

  private reportResult(result: BrainDumpResult): void {
    // Fixed roster: an off-roster AI category is remapped BEFORE it becomes
    // the pending recommendation, so every UI surface only ever sees the 5.
    const mapped = Categories.resolve(result.category);
    if (mapped !== result.category.trim().toLowerCase()) {
      print(
        TAG +
          " AI proposed unknown category '" +
          result.category +
          "' — remapped to '" +
          mapped +
          "' (fixed roster)"
      );
    }
    const pending: BrainDumpResult = {
      title: result.title,
      summary: result.summary,
      category: mapped,
    };
    // Nothing is committed yet — the category is only a recommendation.
    this.pendingResult = pending;
    this.pendingChoice = null; // fresh note — selection starts at the recommendation
    print(TAG + " ─── parsed note (pending) ───");
    print(TAG + " title:    " + pending.title);
    print(TAG + " summary:  " + pending.summary);
    print(
      TAG +
        " category: " +
        pending.category +
        " — recommended; accept or tap a category to change"
    );
    this._onResult.invoke(pending);
  }
}
