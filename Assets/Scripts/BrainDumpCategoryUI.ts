/**
 * BrainDumpCategoryUI — the category list, in two modes (Stage 3.0).
 *
 * The roster is FIXED (BrainDumpCategories): five categories, each showing a
 * transparent-background render of its actual alebrije creature as the row
 * icon (Assets/Icons/animal_<animal>.png). There is NO new-category flow —
 * the modal, icon generation, and runtime mesh generation are gone.
 *
 * CONFIRM mode (capture flow): hidden while idle; built ON DEMAND (runtime
 * component creation initializes inline — avoids the UIKit disabled-before-
 * OnStart trap) when a capture summary lands (controller.onResult), with the
 * AI-recommended category PRE-SELECTED (the controller has already remapped
 * off-roster recommendations onto the fixed five). Selection is shown with
 * COLOR (green label); tapping a row changes the selection only (mirrored
 * into the controller via setPendingCategoryChoice so the capture-button
 * "✓ File" accept commits the same choice). The "OK ✓" row commits; on
 * onNoteCommitted / onFailure the list is destroyed again.
 *
 * BROWSE mode (categories mode, driven by BrainDumpButtonUI's toggle):
 * enterBrowseMode() builds the same five-row list (no OK row); tapping a row
 * calls Bestiary.setCategoryFilter(name) so ONLY that category's creatures
 * stay visible (green = active filter); tapping the selected row again
 * clears the filter. exitBrowseMode() clears the filter and destroys the
 * list. Stage 4's voice command drives the same Bestiary API.
 *
 * Achieved panel (browse mode): entries are GROUPED BY CATEGORY via the pure
 * groupAchieved helper (roster order; off-roster → fallback). Each non-empty
 * category renders a header row (creature icon + category name, Caption
 * role, slightly brighter) followed by up to GROUP_TITLE_CAP achieved titles
 * (dim, icon-less, indented, newest first) and a per-category "+N more"
 * caption when over the cap. Empty categories are skipped; the overall
 * empty state stays ("nothing achieved yet").
 *
 * Row pattern: Button + sole-companion ElementContent (icon-only, left) +
 * raw Text label child at z+0.08 with layoutRect — the EC has no public
 * text-color setter, so the colored selection label is a raw Text (the
 * proven addButtonLabel pattern; a full inner FlexLayout on a button face
 * does NOT render).
 *
 * APIs verified against local source:
 * - FlexLayout.addItems requires autoDiscoverItemsOnStart=false pre-init:
 *   SpectaclesUIKit.lspkg/.../FlexLayout.ts:235/632
 */

import Event, { PublicApi } from "SpectaclesInteractionKit.lspkg/Utils/Event";
import { BackPlate } from "SpectaclesUIKit.lspkg/Scripts/BackPlate";
import { Button } from "SpectaclesUIKit.lspkg/Scripts/Components/Button/Button";
import { ElementContent } from "SpectaclesUIKit.lspkg/Scripts/Components/Content/ElementContent";
import { FlexItem } from "SpectaclesUIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexItem";
import { FlexLayout } from "SpectaclesUIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexLayout";
import {
  FlexAlign,
  FlexAlignSelf,
  FlexDirection,
  FlexJustify,
} from "SpectaclesUIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes";
import { Categories, CategoryInfo } from "./BrainDumpCategories";
import { BrainDumpFollower } from "./BrainDumpFollower";
import { groupAchieved } from "./BrainDumpAchievedGroups";
import type { AchievedGroup } from "./BrainDumpAchievedGroups";
import { BrainDumpBestiary } from "./BrainDumpBestiary";
import { BrainDumpCaptureController } from "./BrainDumpCaptureController";
import { BrainDumpResult } from "./BrainDumpParser";
import { Sfx } from "./BrainDumpSfx";

// ── Icons: the categories' actual creatures (transparent Blender renders) ──
const CREATURE_ICONS: Record<string, Texture> = {
  animal_leopard: requireAsset("../Icons/animal_leopard.png") as Texture,
  animal_bunny: requireAsset("../Icons/animal_bunny.png") as Texture,
  animal_hummingbird: requireAsset("../Icons/animal_hummingbird.png") as Texture,
  animal_dog: requireAsset("../Icons/animal_dog.png") as Texture,
  animal_axolotl: requireAsset("../Icons/animal_axolotl.png") as Texture,
};
const ICON_CHECK = requireAsset("../Icons/check.png") as Texture;
const ICON_CLOSE = requireAsset("../Icons/close.png") as Texture;
/** Display font for the list titles (user's brand font). */
const TITLE_FONT = requireAsset("../Fonts/Butflow.ttf") as Font;

// ── Typography: single source of truth for text size + weight ──────────────
// Editable in the Inspector via this component's "Font Scale" input.
let FONT_SIZE_SCALE = 1.2;

type TextRole = "Subheadline" | "Button" | "Body" | "Caption";

const TYPE_SCALE: Record<TextRole, { size: number; weight: number }> = {
  Subheadline: { size: 41, weight: 700 },
  Button: { size: 39, weight: 500 },
  Body: { size: 39, weight: 500 },
  Caption: { size: 38, weight: 500 },
};

function roleSize(role: TextRole, distanceCm: number = 110): number {
  return TYPE_SCALE[role].size * FONT_SIZE_SCALE * (distanceCm / 110);
}

function applyTextRole(t: Text, role: TextRole, distanceCm: number = 110): void {
  t.size = roleSize(role, distanceCm);
  (t as Text & { weight?: number }).weight = TYPE_SCALE[role].weight;
}

// ── Geometry (cm at the 110 cm focal plane) ────────────────────────────────
// The two modes lay out differently (user request):
//   confirm — WIDE panel BELOW the summary, chips 3-per-row (2 rows + OK)
//   browse  — narrow single-column pill list, shifted LEFT so the list +
//             Achieved panel sit centered as a pair with a gap between.
const LIST_W_CONFIRM = 30;
const LIST_W_BROWSE = 16;
const LIST_PAD = 1.4;
const ROW_H = 3.6;
/**
 * Confirm list sits below the feedback panel. NOTE the offset mismatch: the
 * feedback panel rides BrainDumpButton's follower (y −12) while this list
 * rides BrainDumpCategories' follower (y −4) — 8 cm higher. In THIS root's
 * space the panel spans y +3..+13, and the ~20 cm list needs its top under
 * +3 ⇒ center at −9.
 */
const CONFIRM_LIST_Y = -9;
/** Browse pair: list −10 / achieved +10 → centered together, 4 cm gap. */
const BROWSE_LIST_X = -10;
/** Category bubble chips — pill-shaped. */
const CHIP_H = 3.6;
const CHIP_GAP = 0.8;

function listWidth(mode: ListMode): number {
  return mode === "confirm" ? LIST_W_CONFIRM : LIST_W_BROWSE;
}
function chipsPerRow(mode: ListMode): number {
  return mode === "confirm" ? 3 : 1;
}
function chipWidth(mode: ListMode): number {
  const n = chipsPerRow(mode);
  return (listWidth(mode) - LIST_PAD * 2 - CHIP_GAP * (n - 1)) / n;
}

// Achieved panel (browse mode): sits NEXT TO the category list, to its right.
const ACHIEVED_X_OFFSET = 10; // local cm — mirrors BROWSE_LIST_X (centered pair)
const ACHIEVED_W = 16;
/** Category group header row (creature icon + category name). */
const ACHIEVED_ROW_H = 2.6;
/** Achieved title row (icon-less, indented) — also the "+N more" caption. */
const ACHIEVED_TITLE_ROW_H = 2.0;
/** Title indent — aligns with the header label after its icon + gap. */
const ACHIEVED_TITLE_INDENT = 2.8;

/** X close button diameter (browse list top-right corner), cm. */
const CLOSE_BUTTON_D = 2.6;

// Additive display palette.
const COLOR_PRIMARY = new vec4(1, 1, 1, 1);
const COLOR_ACCENT = new vec4(0.45, 0.9, 0.55, 1);
const COLOR_DIM = new vec4(1, 1, 1, 0.55);
/** Achieved group headers — slightly brighter than the dim titles. */
const COLOR_GROUP_HEADER = new vec4(1, 1, 1, 0.85);

type ListMode = "confirm" | "browse";

@component
export class BrainDumpCategoryUI extends BaseScriptComponent {
  @input controller!: BrainDumpCaptureController;
  @input bestiary!: BrainDumpBestiary;
  /** Multiplier on every text size in the category + achieved panels. */
  @input fontScale: number = 1.3;

  // List (built on demand; destroyed when idle / on mode exit)
  private listPanel: SceneObject | null = null;
  private listContent!: SceneObject;
  private selectedCategory: string | null = null;
  private mode: ListMode | null = null;

  // Achieved panel (browse mode only; built/destroyed with the mode).
  private achievedPanel: SceneObject | null = null;

  /** Fired when the browse list's X button asks to close categories mode.
   *  BrainDumpButtonUI subscribes and runs its OWN exit path (the same one
   *  the toggle button uses) so the capture UI is restored consistently. */
  private _onBrowseCloseRequested = new Event<void>();
  get onBrowseCloseRequested(): PublicApi<void> {
    return this._onBrowseCloseRequested.publicApi();
  }

  onAwake(): void {
    if (this.fontScale > 0) {
      FONT_SIZE_SCALE = this.fontScale;
    }
    this.sceneObject.createComponent("Component.Canvas");
    // Lazy head-follow (matches BrainDumpButtonUI) so the confirm/browse
    // lists always appear near the user, wherever they wandered.
    const follower = this.sceneObject.createComponent(
      BrainDumpFollower.getTypeName()
    ) as BrainDumpFollower;
    follower.init(new vec3(0, -4, 110), 1.6); // centered on the buttons
    this.createEvent("OnStartEvent").bind(() => {
      this.controller.onResult.add((result: BrainDumpResult) =>
        this.showConfirmList(result.category)
      );
      this.controller.onNoteCommitted.add(() => this.hideConfirmList());
      this.controller.onFailure.add(() => this.hideConfirmList());
      // A completion while browse mode is open (creatures stay pinchable in
      // categories mode) refreshes the Achieved panel in place.
      this.bestiary.onAchievedChanged.add(() => {
        if (this.mode === "browse") {
          this.rebuildAchievedPanel();
        }
      });
    });
  }

  // ---------------------------------------------------------- confirm mode

  /** Build + show the list for a pending note, recommendation pre-selected.
   *  (The controller already remapped the recommendation onto the roster.) */
  private showConfirmList(recommended: string): void {
    this.selectedCategory = Categories.resolve(recommended);
    this.mode = "confirm";
    this.rebuildList();
  }

  /** Destroy the confirm list — the idle scene has no list. */
  private hideConfirmList(): void {
    if (this.mode !== "confirm") {
      return;
    }
    this.mode = null;
    this.selectedCategory = null;
    this.destroyList();
  }

  // ----------------------------------------------------------- browse mode

  /** Categories mode (BrainDumpButtonUI toggle): show the browsable list
   *  plus the Achieved panel beside it.
   *  Selection = the Bestiary's active category filter. */
  enterBrowseMode(): void {
    this.mode = "browse";
    this.selectedCategory = this.bestiary.getCategoryFilter();
    this.rebuildList();
    this.rebuildAchievedPanel();
  }

  /** Exit categories mode: clear the filter, destroy list + Achieved panel. */
  exitBrowseMode(): void {
    if (this.mode !== "browse") {
      return;
    }
    this.bestiary.setCategoryFilter(null);
    this.mode = null;
    this.selectedCategory = null;
    this.destroyList();
    this.destroyAchievedPanel();
  }

  // ------------------------------------------------------------ list build

  private destroyList(): void {
    if (this.listPanel) {
      this.listPanel.destroy();
      this.listPanel = null;
    }
  }

  /** Full teardown + rebuild — a fresh FlexLayout never has stale items. */
  private rebuildList(): void {
    this.destroyList();
    if (this.mode === null) {
      return;
    }
    this.buildList(this.mode);
  }

  private buildList(mode: ListMode): void {
    const panel = global.scene.createSceneObject("CategoryList");
    panel.setParent(this.sceneObject);
    // Confirm: centered, BELOW the feedback panel (which holds the summary).
    // Browse: shifted left so list + Achieved read as one centered pair.
    panel
      .getTransform()
      .setLocalPosition(
        mode === "confirm"
          ? new vec3(0, CONFIRM_LIST_Y, 0)
          : new vec3(BROWSE_LIST_X, 0, 0)
      );
    this.listPanel = panel;

    // No backplate (user request): the chips float free in space.

    this.listContent = global.scene.createSceneObject("Content");
    this.listContent.setParent(panel);
    this.listContent.getTransform().setLocalPosition(new vec3(0, 0, 0.6));

    const col = this.listContent.createComponent(
      FlexLayout.getTypeName()
    ) as FlexLayout;
    col.autoDiscoverItemsOnStart = false; // we addItems manually
    col.width = listWidth(mode);
    col.height = -1; // auto — plate hugs content, so the panel GROWS
    col.direction = FlexDirection.Column;
    col.alignItems = FlexAlign.Stretch;
    col.justifyContent = FlexJustify.Start;
    col.rowGap = 0.8;
    col.paddingTop = LIST_PAD;
    col.paddingBottom = LIST_PAD;
    col.paddingLeft = LIST_PAD;
    col.paddingRight = LIST_PAD;

    // Browse mode: X close button pinned at the panel's TOP-RIGHT corner —
    // absolute child (never a flex member), placed once the layout reports
    // the panel's final size (the plate grows with its content).
    let closeSO: SceneObject | null = null;
    if (mode === "browse") {
      closeSO = global.scene.createSceneObject("BrowseClose");
      closeSO.setParent(panel);
      const inset = CLOSE_BUTTON_D / 2 + 0.5;
      closeSO.getTransform().setLocalPosition(
        new vec3(listWidth(mode) / 2 - inset, 2, 0.7) // provisional until layout
      );
      this.makeRoundIconButton(closeSO, ICON_CLOSE, CLOSE_BUTTON_D, () => {
        // Same exit path as the toggle button — ButtonUI restores the
        // capture UI and calls exitBrowseMode (list destroy included).
        this._onBrowseCloseRequested.invoke();
      });
    }

    col.onLayoutComplete.add((r) => {
      if (closeSO !== null && !isNull(closeSO)) {
        const inset = CLOSE_BUTTON_D / 2 + 0.5;
        closeSO.getTransform().setLocalPosition(
          new vec3(
            r.containerWidth / 2 - inset,
            r.containerHeight / 2 - inset,
            0.7
          )
        );
      }
    });

    const items: FlexItem[] = [];
    items.push(
      this.addListHeader(
        this.listContent,
        mode === "confirm" ? "File under…" : "Categories"
      )
    );
    // Bubble chips (reference: sticker-tag pills) — all one color; the
    // selected chip flips to the accent style. Selection changes REBUILD the
    // list (UIKit button styles are fixed at init). Confirm: 3 per row (wide
    // panel, 2 rows). Browse: 1 per row (narrow single-column list).
    const cats = Categories.list();
    const perRow = chipsPerRow(mode);
    for (let i = 0; i < cats.length; i += perRow) {
      items.push(this.addChipRow(cats.slice(i, i + perRow), mode));
    }
    if (mode === "confirm") {
      items.push(this.addOkRow());
    }
    col.addItems(items); // mandatory — children stack at origin otherwise
  }

  private addListHeader(parent: SceneObject, label: string): FlexItem {
    const so = global.scene.createSceneObject("Header");
    so.setParent(parent);
    const t = so.createComponent("Component.Text") as Text;
    t.text = label;
    t.depthTest = true;
    t.font = TITLE_FONT; // Butflow — the brand display font
    applyTextRole(t, "Subheadline");
    t.textFill.color = COLOR_PRIMARY;
    t.horizontalAlignment = HorizontalAlignment.Center;
    t.verticalAlignment = VerticalAlignment.Center;
    t.horizontalOverflow = HorizontalOverflow.Overflow;
    t.verticalOverflow = VerticalOverflow.Overflow;
    t.layoutRect = Rect.create(-0.5, 0.5, -0.5, 0.5);
    const item = so.createComponent(FlexItem.getTypeName()) as FlexItem;
    item.alignSelf = FlexAlignSelf.Stretch;
    item.overrideHeight = 3.0; // room for the Butflow display face
    return item;
  }

  /** One grid row holding up to two bubble chips, centered.
   *  Composite flex row = FlexItem + inner FlexLayout on the SAME SO
   *  (mandatory — a bare FlexItem SO gets scaled by the fallback handler). */
  private addChipRow(cats: CategoryInfo[], mode: ListMode): FlexItem {
    const rowSO = global.scene.createSceneObject("ChipRow");
    rowSO.setParent(this.listContent);
    const rowItem = rowSO.createComponent(FlexItem.getTypeName()) as FlexItem;
    rowItem.alignSelf = FlexAlignSelf.Stretch;
    rowItem.overrideHeight = CHIP_H;

    const row = rowSO.createComponent(FlexLayout.getTypeName()) as FlexLayout;
    row.autoDiscoverItemsOnStart = false;
    row.width = listWidth(mode) - LIST_PAD * 2;
    row.height = CHIP_H;
    row.direction = FlexDirection.Row;
    row.alignItems = FlexAlign.Center;
    row.justifyContent = FlexJustify.Center;
    row.columnGap = CHIP_GAP;

    const items: FlexItem[] = [];
    for (const cat of cats) {
      items.push(this.addCategoryChip(rowSO, cat, mode));
    }
    row.addItems(items);
    return rowItem;
  }

  /**
   * Bubble chip: pill Button (shape "Round" on a rectangular size) with the
   * creature icon + name via ElementContent. All chips share one neutral
   * style; the SELECTED chip is built with the accent "Primary" style —
   * selection taps rebuild the list, so the recolor is a fresh build.
   */
  private addCategoryChip(
    parent: SceneObject,
    cat: CategoryInfo,
    mode: ListMode
  ): FlexItem {
    const so = global.scene.createSceneObject("Chip-" + cat.name);
    so.setParent(parent);
    so.getTransform().setLocalPosition(new vec3(0, 0, 0.02));
    const selected = cat.name === this.selectedCategory;

    const btn = so.createComponent(Button.getTypeName()) as Button;
    btn.setVariant({
      theme: "SnapOS2",
      shape: "Capsule", // pill — "Round" would force a full circle
      style: selected ? "Primary" : "PrimaryNeutral",
    });
    btn.size = new vec3(chipWidth(mode), CHIP_H, 1);
    btn.onTriggerUp.add(() => {
      Sfx.click();
      mode === "confirm"
        ? this.onConfirmChipTapped(cat.name)
        : this.onBrowseChipTapped(cat.name);
    });

    const ec = so.createComponent(ElementContent.getTypeName()) as ElementContent;
    ec.leadingIcon =
      CREATURE_ICONS[cat.icon] ?? CREATURE_ICONS["animal_leopard"];
    ec.leadingIconSize = 2.4;
    ec.text = cat.name;
    ec.textSize = roleSize("Body"); // big — readability over fit
    if (mode === "browse") {
      ec.contentAlignment = "left"; // single-column pills read as a list
    }

    const item = so.createComponent(FlexItem.getTypeName()) as FlexItem;
    item.overrideWidth = chipWidth(mode);
    item.overrideHeight = CHIP_H;
    return item;
  }

  /** Confirm chip tap: change SELECTION only (rebuild recolors). Commit on OK. */
  private onConfirmChipTapped(name: string): void {
    this.selectedCategory = name;
    this.controller.setPendingCategoryChoice(name);
    this.rebuildList();
    print("[BrainDump] category selected: " + name);
  }

  /** Browse chip tap: filter the bestiary. Tapping the active chip clears.
   *  The Achieved panel follows the same selection (only the filtered
   *  category's achievements while one is active). */
  private onBrowseChipTapped(name: string): void {
    if (this.selectedCategory === name) {
      this.selectedCategory = null;
      this.bestiary.setCategoryFilter(null);
    } else {
      this.selectedCategory = name;
      this.bestiary.setCategoryFilter(name);
    }
    this.rebuildList();
    this.rebuildAchievedPanel();
  }

  /** "OK ✓" row at the bottom of the confirm list — commits the selection. */
  /** Round ✓ button, centered — commits the selection (replaces "OK"). */
  private addOkRow(): FlexItem {
    const OK_D = 4.4;
    const so = global.scene.createSceneObject("OkRow");
    so.setParent(this.listContent);
    const item = so.createComponent(FlexItem.getTypeName()) as FlexItem;
    item.alignSelf = FlexAlignSelf.Stretch;
    item.overrideHeight = OK_D + 0.4;

    const row = so.createComponent(FlexLayout.getTypeName()) as FlexLayout;
    row.autoDiscoverItemsOnStart = false;
    row.width = listWidth("confirm") - LIST_PAD * 2;
    row.height = OK_D + 0.4;
    row.direction = FlexDirection.Row;
    row.alignItems = FlexAlign.Center;
    row.justifyContent = FlexJustify.Center;

    const btnSO = global.scene.createSceneObject("OkButton");
    btnSO.setParent(so);
    btnSO.getTransform().setLocalPosition(new vec3(0, 0, 0.02));
    const btn = btnSO.createComponent(Button.getTypeName()) as Button;
    btn.setVariant({ theme: "SnapOS2", shape: "Round", style: "Primary" });
    btn.size = new vec3(OK_D, OK_D, 1);
    const ec = btnSO.createComponent(
      ElementContent.getTypeName()
    ) as ElementContent;
    ec.leadingIcon = ICON_CHECK;
    ec.leadingIconSize = 2.4;
    btn.onTriggerUp.add(() => {
      Sfx.click();
      this.onOkPressed();
    });
    const btnItem = btnSO.createComponent(FlexItem.getTypeName()) as FlexItem;
    btnItem.overrideWidth = OK_D;
    btnItem.overrideHeight = OK_D;
    row.addItems([btnItem]);
    return item;
  }

  private onOkPressed(): void {
    this.controller.confirmPendingCategory(this.selectedCategory ?? undefined);
    // onNoteCommitted hides the list.
  }

  // -------------------------------------------------------- achieved panel

  private destroyAchievedPanel(): void {
    if (this.achievedPanel) {
      this.achievedPanel.destroy();
      this.achievedPanel = null;
    }
  }

  /** Full teardown + rebuild (same stale-FlexItem rule as the list). */
  private rebuildAchievedPanel(): void {
    this.destroyAchievedPanel();
    if (this.mode !== "browse") {
      return;
    }
    this.buildAchievedPanel();
  }

  /** The bucketlist panel NEXT TO the category list (browse mode only):
   *  header + per-category groups in roster order (groupAchieved: category
   *  header row, up to GROUP_TITLE_CAP newest titles, per-category "+N
   *  more"), or a dim empty state when nothing is achieved at all. */
  private buildAchievedPanel(): void {
    const panel = global.scene.createSceneObject("AchievedPanel");
    panel.setParent(this.sceneObject);
    panel.getTransform().setLocalPosition(new vec3(ACHIEVED_X_OFFSET, 0, 0));
    this.achievedPanel = panel;

    const plate = panel.createComponent(BackPlate.getTypeName()) as BackPlate;

    const content = global.scene.createSceneObject("Content");
    content.setParent(panel);
    content.getTransform().setLocalPosition(new vec3(0, 0, 0.6));

    const col = content.createComponent(FlexLayout.getTypeName()) as FlexLayout;
    col.autoDiscoverItemsOnStart = false; // we addItems manually
    col.width = ACHIEVED_W;
    col.height = -1; // auto — plate hugs content (same pattern as the list)
    col.direction = FlexDirection.Column;
    col.alignItems = FlexAlign.Stretch;
    col.justifyContent = FlexJustify.Start;
    col.rowGap = 0.5;
    col.paddingTop = LIST_PAD;
    col.paddingBottom = LIST_PAD;
    col.paddingLeft = LIST_PAD;
    col.paddingRight = LIST_PAD;

    col.onLayoutComplete.add((r) => {
      plate.size = new vec2(r.containerWidth, r.containerHeight);
    });

    const items: FlexItem[] = [];
    items.push(this.addListHeader(content, "Achieved"));

    const achieved = this.bestiary.getAchieved();
    if (achieved.length === 0) {
      items.push(this.addAchievedCaption(content, "nothing achieved yet"));
    } else {
      // Grouped by category, roster order (pure helper — node-tested).
      // While a category filter is active, only ITS achievements show —
      // the panel mirrors what's visible in the scene (user feedback).
      let groups = groupAchieved(achieved, Categories.names(), (n) =>
        Categories.resolve(n)
      );
      if (this.selectedCategory !== null) {
        groups = groups.filter((g) => g.category === this.selectedCategory);
        if (groups.length === 0) {
          items.push(
            this.addAchievedCaption(content, "nothing achieved here yet")
          );
        }
      }
      for (const g of groups) {
        items.push(this.addAchievedGroupHeader(content, g));
        for (const title of g.titles) {
          items.push(this.addAchievedIndentedRow(content, title));
        }
        if (g.overflow > 0) {
          items.push(
            this.addAchievedIndentedRow(content, "+" + g.overflow + " more")
          );
        }
      }
    }
    col.addItems(items); // mandatory — children stack at origin otherwise
  }

  /** Achieved GROUP HEADER row: the category's creature render (standalone
   *  icon-only ElementContent — no sibling Element, sizeOverride mode) + the
   *  category name (Caption role, slightly brighter than the dim titles).
   *  Non-interactive.
   *
   *  Structure matters: the row is FlexItem + INNER FlexLayout on the SAME
   *  SceneObject (the nested-layout pattern the idea panel's Actions row
   *  uses). A bare SceneObject holding only a FlexItem gets SCALED by the
   *  Layout2D fallback handler to fill the row — children (icon image,
   *  label glyphs) inherit the non-uniform scale and render as a smear.
   *  With the inner layout, the EC and Text members are sized by their own
   *  item handlers (EC via its UIKit brand, Text via layoutRect writes). */
  private addAchievedGroupHeader(
    parent: SceneObject,
    g: AchievedGroup
  ): FlexItem {
    const rowSO = global.scene.createSceneObject("AchievedGroup-" + g.category);
    rowSO.setParent(parent);
    const item = rowSO.createComponent(FlexItem.getTypeName()) as FlexItem;
    item.alignSelf = FlexAlignSelf.Stretch;
    item.overrideHeight = ACHIEVED_ROW_H;

    const row = rowSO.createComponent(FlexLayout.getTypeName()) as FlexLayout;
    row.autoDiscoverItemsOnStart = false; // we addItems manually
    row.width = ACHIEVED_W - LIST_PAD * 2;
    row.height = ACHIEVED_ROW_H;
    row.direction = FlexDirection.Row;
    row.alignItems = FlexAlign.Center;
    row.justifyContent = FlexJustify.Start;
    row.columnGap = 0.6;

    // Icon (left): standalone EC clones its own image material internally.
    const iconSO = global.scene.createSceneObject("Icon");
    iconSO.setParent(rowSO);
    iconSO.getTransform().setLocalPosition(new vec3(0, 0, 0.08));
    const ec = iconSO.createComponent(
      ElementContent.getTypeName()
    ) as ElementContent;
    ec.sizeOverride = new vec2(2.2, 2.2);
    ec.leadingIconSize = 2.0;
    const cat = Categories.get(g.category);
    ec.leadingIcon =
      CREATURE_ICONS[cat !== null ? cat.icon : ""] ??
      CREATURE_ICONS["animal_bunny"];
    const iconItem = iconSO.createComponent(FlexItem.getTypeName()) as FlexItem;
    iconItem.overrideWidth = 2.2;
    iconItem.overrideHeight = 2.2;

    // Category name (brighter than titles, Caption role).
    const labelSO = global.scene.createSceneObject("RowLabel");
    labelSO.setParent(rowSO);
    labelSO.getTransform().setLocalPosition(new vec3(0, 0, 0.08));
    const t = labelSO.createComponent("Component.Text") as Text;
    t.text = g.category;
    t.depthTest = true;
    applyTextRole(t, "Caption");
    t.textFill.color = COLOR_GROUP_HEADER;
    t.horizontalAlignment = HorizontalAlignment.Left;
    t.verticalAlignment = VerticalAlignment.Center;
    t.horizontalOverflow = HorizontalOverflow.Overflow;
    t.verticalOverflow = VerticalOverflow.Overflow;
    const labelW = ACHIEVED_W - LIST_PAD * 2 - 2.2 - 0.6;
    t.layoutRect = Rect.create(0, labelW, -1.1, 1.1);
    const labelItem = labelSO.createComponent(
      FlexItem.getTypeName()
    ) as FlexItem;
    labelItem.overrideWidth = labelW;
    labelItem.overrideHeight = ACHIEVED_ROW_H;

    row.addItems([iconItem, labelItem]);
    return item;
  }

  /** Achieved TITLE row (and the per-category "+N more" caption): icon-less,
   *  dim, indented under its group header. Same FlexItem + inner-FlexLayout
   *  composite as the header row (bare-FlexItem rows get scale-smeared);
   *  the indent is the inner layout's paddingLeft. */
  private addAchievedIndentedRow(parent: SceneObject, text: string): FlexItem {
    const rowSO = global.scene.createSceneObject("AchievedTitle");
    rowSO.setParent(parent);
    const item = rowSO.createComponent(FlexItem.getTypeName()) as FlexItem;
    item.alignSelf = FlexAlignSelf.Stretch;
    item.overrideHeight = ACHIEVED_TITLE_ROW_H;

    const row = rowSO.createComponent(FlexLayout.getTypeName()) as FlexLayout;
    row.autoDiscoverItemsOnStart = false; // we addItems manually
    row.width = ACHIEVED_W - LIST_PAD * 2;
    row.height = ACHIEVED_TITLE_ROW_H;
    row.direction = FlexDirection.Row;
    row.alignItems = FlexAlign.Center;
    row.justifyContent = FlexJustify.Start;
    row.paddingLeft = ACHIEVED_TITLE_INDENT;

    const labelSO = global.scene.createSceneObject("RowLabel");
    labelSO.setParent(rowSO);
    labelSO.getTransform().setLocalPosition(new vec3(0, 0, 0.08));
    const t = labelSO.createComponent("Component.Text") as Text;
    t.text = text;
    t.depthTest = true;
    applyTextRole(t, "Caption");
    t.textFill.color = COLOR_DIM;
    t.horizontalAlignment = HorizontalAlignment.Left;
    t.verticalAlignment = VerticalAlignment.Center;
    t.horizontalOverflow = HorizontalOverflow.Overflow;
    t.verticalOverflow = VerticalOverflow.Overflow;
    const labelW =
      ACHIEVED_W - LIST_PAD * 2 - ACHIEVED_TITLE_INDENT;
    t.layoutRect = Rect.create(0, labelW, -1.0, 1.0);
    const labelItem = labelSO.createComponent(
      FlexItem.getTypeName()
    ) as FlexItem;
    labelItem.overrideWidth = labelW;
    labelItem.overrideHeight = ACHIEVED_TITLE_ROW_H;

    row.addItems([labelItem]);
    return item;
  }

  /** Dim centered caption row (empty state / "+N more"). */
  private addAchievedCaption(parent: SceneObject, text: string): FlexItem {
    const so = global.scene.createSceneObject("Caption");
    so.setParent(parent);
    const t = so.createComponent("Component.Text") as Text;
    t.text = text;
    t.depthTest = true;
    applyTextRole(t, "Caption");
    t.textFill.color = COLOR_DIM;
    t.horizontalAlignment = HorizontalAlignment.Center;
    t.verticalAlignment = VerticalAlignment.Center;
    t.horizontalOverflow = HorizontalOverflow.Overflow;
    t.verticalOverflow = VerticalOverflow.Overflow;
    t.layoutRect = Rect.create(-0.5, 0.5, -0.5, 0.5);
    const item = so.createComponent(FlexItem.getTypeName()) as FlexItem;
    item.alignSelf = FlexAlignSelf.Stretch;
    item.overrideHeight = 1.8;
    return item;
  }

  /** Icon-only ROUND Button (same recipe as BrainDumpIdeaPanel — UIKit
   *  RoundButton is deprecated; setVariant shape "Round" BEFORE the
   *  deferred initialize() so every size write keeps cornerRadius = d/2;
   *  theme/style pinned to the resolved defaults, look unchanged). */
  private makeRoundIconButton(
    so: SceneObject,
    icon: Texture,
    diameter: number,
    onClick: () => void
  ): Button {
    const btn = so.createComponent(Button.getTypeName()) as Button;
    btn.setVariant({ theme: "SnapOS2", shape: "Round", style: "PrimaryNeutral" });
    btn.size = new vec3(diameter, diameter, 1);
    const ec = so.createComponent(ElementContent.getTypeName()) as ElementContent;
    ec.leadingIcon = icon;
    ec.leadingIconSize = 1.5;
    btn.onTriggerUp.add(() => {
      Sfx.click();
      onClick();
    });
    return btn;
  }
}
