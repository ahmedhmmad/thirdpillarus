# Prompt for Figma: design the field app

Paste everything below the line into Figma's AI (First Draft / Make) or give it to a designer. It produces the frames the coding agent will implement.

---

Design a **mobile staff app called "Third Pillar Field"** for Android and iPhone. Staff of a charity use it at in-person distributions in Palestine, Egypt and nearby countries. They:
- sign in;
- pick a distribution;
- scan a family's QR card;
- check the family on screen;
- record the handover with the family's signature or a photo;
- keep working when there is **no internet**, syncing later.

Users are field staff standing outdoors in sunlight, often in a queue of families, one-handed, on mid-range Android phones. Speed, clarity and large touch targets matter more than decoration.

## Languages and direction
- **Arabic (RTL) is the primary language.** English (LTR) is second. Design every frame in **both**, as mirrored pairs.
- Numbers and reference codes stay left-to-right inside Arabic text.
- Use real-length Arabic. Arabic labels run 20–30% longer than English.

## Brand and visual style (use exactly)
- **Colours:**

  | Role | Hex |
  |---|---|
  | Navy (primary, headers, primary buttons) | `#02155A` |
  | Page background | `#F7F3EC` |
  | Cream | `#FDF5E8` |
  | Ink (text) | `#1A1F36` |
  | Secondary text, slate | `#4A5068` |
  | Gold (accent) | `#C98A2E` |
  | Brass (accent text and icons) | `#8A5A1F` |
  | Divider | `#D9CFBD` |
  | Surface | `#FFFFFF` |
  | Error | `#7A2414` |
  | Info tone (bg / text) | `#E3E8F7` / `#02155A` |
  | Warning tone background | `#FBEBD3` |

  Add a success tone: a dark green on a pale green, passing AA contrast.
- **Fonts:**
  - League Spartan for headings (Latin);
  - Source Sans 3 for body (Latin);
  - Oswald for numbers, counts and reference codes;
  - **IBM Plex Sans Arabic** for all Arabic in the app.
- **Feel:** calm, trustworthy, dignified. Warm paper-like background, navy structure, gold used sparingly. No stock photos and no illustrations of people.
- **Neutral wording:** nothing on screen may suggest to an onlooker what a family receives. No "aid", "zakat", "poor" or amounts on any screen a family can see. Use "Collection", "Distribution", "Family".
- Logo: the Third Pillar mark on navy. Leave a placeholder frame if the logo isn't loaded.

## Frames and sizes
- **Android:** 360 × 800. **iPhone:** 390 × 844. Check the main screens at 320 width too.
- Use auto layout everywhere, so text scaling to 200% can be checked.
- **Touch targets:** at least 48 × 48 dp. The main action on each screen sits in the bottom thumb zone.
- **Contrast:** WCAG AA minimum. Status is never shown by colour alone; always pair it with an icon and a word.

## Screens to design (each in Arabic and English, with the states listed)
1. **Splash / app start.** Shows the logo. States: checking for updates; **Update required** (blocks the app, with a store button); **This phone is blocked** (says why and who to contact).
2. **Sign in.** Organisation sign-in button (it opens the browser), then a device unlock with fingerprint or face. States: no internet ("Sign in needs internet once; after that you can work offline"); error with reason.
3. **Country picker.** Shown only for staff who work in more than one country.
4. **Home.** Shows:
   - today's and upcoming distributions;
   - a connection banner: **Online**, **Offline**, or **Local network (hub)**;
   - the unsent queue count;
   - the last sync time.
5. **Distributions list → Distribution detail.** Shows name, date and time, location, programme and counts (expected, collected, remaining). Main action: **Download for offline**, with a progress state and a "Ready offline" state.
6. **Scan.** A full camera view with a scan frame, a torch toggle and "Type the code instead". It scans fast and repeatedly: after each result, the screen returns to scanning in one tap.
7. **Scan result card.** One frame per state, each with icon, colour tone and a plain sentence:
   - **Eligible: ready to collect.** Shows the family name, the reference code, the card holder ("Head of family" or "Spouse card"), the household members count, and an optional photo slot that is off by default.
   - **Already collected.** Shows who collected, when, and on which phone.
   - **Not on this distribution's list.**
   - **Card cancelled / replaced.**
   - **Card not recognised.**
   - **Needs a supervisor.** Opens the PIN entry.
   - **Offline: checked against the downloaded list.** A small badge.
8. **Lookup.** Search a family by name or reference code when they have no card. Shows a result list and "No match" with the next step.
9. **Family screen.** Shows the family summary, members, previous collections at this distribution, and the main action **Confirm handover**.
10. **Handover confirmation.** Choose a method: **Signature**, **Photo of the family member**, or **Thumbprint photo**. It continues to the:
    - **Signature pad**: full width, with Clear and Done, and a landscape option;
    - **Photo capture**: camera, review, retake;
    - **Supervisor PIN pad**: for overrides, with the reason chosen from a list.
11. **Receipt.** Collection recorded: time, family reference and the staff name, with "Next family" as the big action. Saved offline when there's no internet.
12. **Queue (unsent).** A list of records waiting to send, each with a status: waiting, sending, sent, failed + reason, conflict needs review. Main action: **Send now**. Show an empty state.
13. **Local network (hub) mode.**
    - Start a hub: this phone becomes the hub, shows a QR code that other phones scan to join, and the joined phones list.
    - Join a hub.
    - A persistent banner while connected.
    - "Hub lost" state.
14. **Offline assistance log.** Record assistance given outside a distribution: type and note. Saved offline.
15. **Family photo and document capture.** Choose a document type, take the photo, check and crop, then save it encrypted (show an "Encrypted on this phone" note).
16. **Settings / account.**
    - Signed-in staff name, country, language switch (العربية / English).
    - App version, "Last synced".
    - **Sign out**, with a warning if there are unsent records: "3 records not sent yet. Send them before signing out."
17. **System states to include as components:**
    - offline banner, syncing banner, hub banner;
    - toast and snackbar;
    - a confirmation dialog;
    - a blocking error with the reason and who to contact;
    - an empty state;
    - a loading skeleton;
    - permission requests (camera, photos) with the "why" explained first.

## App icon and store assets
- **App icon:** the Third Pillar mark on navy `#02155A`. Provide Android adaptive foreground and background layers (108 dp grid), and an iOS 1024 × 1024 version with no transparency.
- **Splash:** navy background with a centred mark.
- **Store screenshot frames** (Arabic and English) built from the screens above with **fake sample data**: Home, Scan, Scan result (Eligible), Signature, Queue, Offline banner.
  - Sizes: Android phone 1080 × 1920; iPhone 6.7" 1290 × 2796 and 6.5" 1242 × 2688.
  - Each has a short caption line on navy.

## Components and handoff
- Build a component library page:
  - buttons (primary navy, secondary outline, destructive, text);
  - inputs, PIN pad, list rows, status chips (one per scan state), cards, banners, bottom sheet, dialog, tab/segmented control, the signature pad, the camera overlay.
- Use **variables / design tokens** for every colour, font style, spacing step (4 / 8 / 12 / 16 / 24 / 32) and radius (8, 12, 16) above. Name them to match the code: `navy`, `page`, `cream`, `ink`, `slate`, `gold`, `brass`, `divider`, `surface`, `red`, `infoBg`, `infoFg`, `warnBg`.
- Give every frame a clear name: `Screen / State / Language`, for example `Scan result / Already collected / AR`.
- Add a short **flow page** connecting the screens in order: start → sign in → home → distribution → download → scan → result → family → handover → receipt → next family, plus the queue and hub branches.
- Keep sample names and numbers obviously fake (e.g. "Family A-1042"). No real people.
