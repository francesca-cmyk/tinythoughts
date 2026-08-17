# Tiny Thoughts 💭

**A spatial idea-capture Lens for Snap Spectacles** — built for the CLAD Summer Hackathon #1 (theme: *Organize*).

Speak an idea → AI summarizes it → a low-poly **alebrije creature** hatches into your room carrying it. Five fixed categories, each with its own animal:

| Category | Creature |
|---|---|
| random ideas | Bunny |
| creative projects | Leopard |
| plans | Hummingbird |
| to do | Dog |
| dreams | Axolotl |

Pinch a creature to read the idea (complete ✓ or delete 🗑), drag it around your space, browse/filter by category, and grow an **achieved bucketlist**. Ideas persist on-device and sync to the cloud — manage them from your phone at **tt.raccoonies.studio** with a 4-character pair code.

## Tech
- **Lens Studio 5.23** (SPECS) — this project; a Lens Studio **5.15.4 Spectacles (2024)** port exists alongside it
- Built-in **AsrModule** speech-to-text → **OpenAI (gpt-4o-mini)** via Remote Service Gateway for `{title, summary, category}` structured summarization
- **SpectaclesInteractionKit + SpectaclesUIKit** for hand interactions and UI
- **Supabase** (REST + RLS) for cloud sync; static web companion in `Assets/Website/`
- Creatures: SPECS text-to-3D generated GLBs, hand-tuned prompts (Oaxacan alebrije folk-art style)
- Built almost entirely through an agentic Lens Studio workflow (Claude + Lens Studio MCP)

## Setup
1. Open in Lens Studio 5.23+
2. Select the `RemoteServiceGatewayCredentials` object and paste your own **OpenAI / Google / Snap** tokens (generate the Snap token with the RSG Token plugin). Tokens are intentionally stripped from this repo.
3. For the web companion: see `Assets/Website/README.md` (Supabase schema + policies included).

Made with 💛 by Raccoonies Studio.
