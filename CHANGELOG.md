# Changelog

## 0.8.46 — 2026-12-21

- Choose both critical Discovery rewards in one dialog, including questions about two different trained skills.
- Explain how many discoveries a successful check earned in chat and account for limited remaining choices.
- Use the original player and target when the GM resolves a pending Discovery.

## 0.8.45 — 2026-12-11

- Support recurring narrative complications when Awareness crosses a configured interval, including immediate check and manual adjustments.
- Ask about Edge before finalizing a failed infiltration check and migrate the evacuation encounter's duplicate Disaster cues to one recurring complication.
- Apply the evacuation avalanche's special critical-failure Awareness increase.

## 0.8.44 — 2026-12-11

- Keep infiltration obstacle GM notes and requirements out of player views; show editable player guidance alongside Overcome checks.

## 0.8.43 — 2026-12-11

- Show listed infiltration obstacle checks before other skills, while retaining GM approval for proposed approaches.

## 0.8.42 — 2026-11-27

- Fixed Scene Carousel backdrop synchronization for all encounter types. The integration checks the current Carousel backdrop ID and actual tile image instead of caching its last request, so manual changes, stale tiles, replaced artwork, and returning to an encounter can be reconciled correctly.

## 0.8.41 — 2026-11-26

- Added **Obstacle Order → Any order — PCs choose** for Beat the Clock chases. Each PC can select an unfinished obstacle independently; existing encounters default to sequential order.
- Clarified that unchecking **Obscure future obstacles from players** displays all obstacles.
- Completed chase obstacles now display a checkmark and **Overcome**, remain visible, and cannot be selected for further checks.
- Any-order victory requires every obstacle to be complete. Queued and approved checks are rejected if their obstacle has already been completed or their PC has already acted.
- Outcome corrections preserve the restored pre-check snapshot rather than replacing it with the completed state.

## 0.8.40 — 2026-11-22

- Removed the erroneous **Influence Phase Backdrops** controls from Chase, Research, Skill, and Infiltration editors. Each encounter type now names only the records it can present.
- Chase headers now use the **Encounter Icon**. Chase obstacle cards show their assigned Scene Carousel backdrop, falling back through the obstacle image and encounter icon.
- Renamed **Encounter Image** to **Encounter Icon** to distinguish it from Cinematic Background and Scene Carousel backdrops.

## 0.8.39 — 2026-11-22

- Added optional **Scene Carousel** presentation for every encounter type. An encounter can retain its cinematic overlay, use the currently active Scene, or be tied to a chosen Scene.
- Added GM backdrop assignments for the default encounter state, Influence phases, every target/source/obstacle/challenge, and Infiltration objectives and complications.
- When a valid Carousel assignment is available, the module changes only the Scene backdrop and leaves the canvas interactive. A tied inactive Scene prompts the GM to activate it before the encounter begins; unavailable Carousel content safely falls back to the existing cinematic presentation.

## 0.8.38 — 2026-11-20

- Fixed Mythic **Rewrite Fate** and other Fortune rerolls for player-owned pending checks when PF2e preserves a GM-authored chat card. The pending-check ID and matching actor now identify the reroll, so its result automatically resolves the check and removes **Keep Result**.

## 0.8.37 — 2026-11-20

- Fixed native **Rewrite Fate** and other Fortune replacements that update an existing chat card through PF2e context flags rather than a `rolls` update. Their replacement result now automatically finalizes every automated encounter check and removes **Keep Result**.

## 0.8.36 — 2026-11-20

- Replaced the misleading **Reset Actions** control with **Undo Roll**. It restores the exact runtime state immediately before the latest resolved roll, removes its log and encounter effects, and can be used repeatedly to walk backward through a test run.
- Made **Undo Roll** available in GM Tools for every encounter type, including Starship.

## 0.8.35 — 2026-11-20

- Added Research Interval flow: every participant gets one check per interval, the tracker clearly shows the current interval, and the GM can be prompted to start the next interval once everyone has acted.
- Added optional Research world-clock advancement using the configured interval duration.
- Added **Test Player Check** and **Reset Encounter** to GM Tools across Influence, Research, Chase, Skill, Infiltration, and Starship encounters. Test checks create normal request, approval, roll, result, and chat-card records; Reset clears live encounter progress while retaining encounter setup.
- Added GM Tools to the Starship tracker. Starship reset restores crew-role selection and the ship-state snapshot captured when the encounter was activated.

## 0.8.34 — 2026-11-20

- Fixed native Hero Point and **Rewrite Fate** rerolls that create a replacement chat card. Every recognized Fortune replacement now automatically finalizes its approved check across Influence, Discovery, Research, Chase, Skill, Infiltration, and Starship encounters.

## 0.8.33 — 2026-11-20

- Fixed **Undo Last Check** as a true do-over. Undo now removes the completed check, its player-roll request, and its encounter effects, returning that PC to an available action state for a fresh check instead of leaving their player panel awaiting the prior result.

## 0.8.30 — 2026-11-18

- Added ordered **Skill Encounter** challenges. The GM can reveal one challenge at a time, require every PC to succeed or designate one PC, record GM-only failure consequences, and reveal the next challenge only after the current rule is complete. Completed challenges disappear from player view; the last challenge automatically wins the encounter.
- New encounters and their default challenges now use Lex's reusable Forge artwork paths: `my-icons/lex-generic-encounter-icon.webp`, `my-assets/lex-generic-encounter-cinematic.webp`, and `my-assets/lex-generic-challenge.webp` instead of PF2e/SF2e system icons.

## 0.8.29 — 2026-11-14

- Fixed the Infiltration editor’s **Overcome Checks** tab. Each obstacle now presents its configured Overcome checks and the correct **Add Overcome Check** control; unrelated Discovery Skills, Influence Skills, and the Influence-only text parser no longer appear.
- Updated Infiltration drag-and-drop copy to consistently refer to obstacles rather than Influence targets.

## 0.8.28 — 2026-11-14

- Rebuilt the GM encounter footer around live progress controls: phase or round advancement, declared outcomes, player access, and pause/resume remain immediately available while manual adjustments and recovery tools move into a compact **GM Tools** dialog.
- Added an encounter-aware **GM Tools** dialog for manual point adjustments, action resets, the safely scoped **Undo Last Check**, Infiltration Awareness and Edge controls, complications, editing, and special encounter actions.
- Consolidated Pending Check controls so normal resolution is prominent and recovery actions live in a compact **More options** disclosure.

## 0.8.27 — 2026-11-13

- Added **Hide future obstacles from players** to Infiltration encounter settings, enabled by default. Players can review completed obstacles and the current obstacle while the GM retains the full objective board. The player sidebar follows the same visibility rule.
- Completing a group Infiltration obstacle now advances the active obstacle to the next unresolved one, so the newly revealed obstacle is immediately playable.
- Continued the player-facing tracker polish across encounter types: controlled single-PC users are selected automatically, player actions sit near the header, and an optional **Situation and Stakes** briefing can collapse when space is tight.
- Restricted **Undo Last Check** to the most recently resolved check. It no longer restores editor saves, pause/resume state, or unrelated encounter lifecycle changes.

## 0.8.26 — 2026-11-13

- Player-specific **My Best Influence Option** discoveries now identify the character whose statistics produced the recommendation, such as **Felix's best Influence option — Diplomacy**.

## 0.8.25 — 2026-11-13

- GM approval now immediately triggers the approved PF2e check on the acting player's own Foundry client. The roll remains player-authored, preserving Hero Point, Rewrite Fate, and Bonus Die controls on its normal chat card.
- Removed the redundant player-facing **Roll [Skill]** button from every automated encounter tracker. The action dock now reports that the approved roll is underway, then offers **Keep Result** or the Fortune-effect path.

## 0.8.24 — 2026-11-13

- Rebuilt the GM **Pending Checks** controls into resolution and cleanup groups so every button remains inside the request row. **Forget** is now **Clear Stuck Request**; canceling still sends the player a cancellation card.
- Replaced **Submit Final Result** with **Keep Result** and clear Fortune-effect guidance. A Hero Point, Rewrite Fate, or Bonus Die replacement automatically finalizes the approved result after PF2e records the replacement roll.

## 0.8.23 — 2026-11-13

- Streamlined the player-facing tracker for single-target Influence encounters while preserving the GM view. The target portrait and name now serve as the header, the redundant target card and participant roster are removed, and a player who controls one participating PC is selected automatically.
- Moved **Discovery Check** and **Influence Check** controls directly below the header, so they remain immediately visible instead of being buried beneath encounter detail. Optional target appearance is now a compact disclosure.

## 0.8.22 — 2026-11-12

- Preserved player-owned PF2e Hero Point rerolls across every automated encounter type: Influence, Discovery, Research, Chase, Skill, Infiltration, and Starship. An approved player roll remains pending until the player submits its final result, and a Hero Point reroll updates that pending result.
- Added a GM-only **Correct Outcome** control for the most recent resolved check. It safely restores the pre-check state, reapplies the chosen degree of success, updates the tracker, and posts an explicit correction card to chat. Undo later encounter changes before correcting an earlier check.
- Improved Discovery choices so a discovery learned earlier in a critical-success selection cannot be selected again. Added player-safe discoveries for **My Best Influence Option** and **Best Party Lore Option**, which compare configured DCs and actual PC modifiers without exposing numbers.

## 0.8.21 — 2026-11-08

- Fixed saving, deleting, or otherwise persisting an encounter reopening the active or paused encounter tracker. Directory data now refreshes without treating Journal and setting updates as a request to open the tracker.

## 0.8.20 — 2026-11-08

- Expanded **Manual Mode** into a GM-configurable policy for every encounter type: Influence, Research, Chase, Skill, Infiltration, and Starship.
- Added **Manual Mode — All Encounter Types** to override the individual encounter-type settings for a fully table-rolled game.
- Manual Starship encounters retain role and action selection, then let a player mark their selected action resolved while the GM records the outcome.

## 0.8.19 — 2026-11-07

- Added **Infiltration Encounters** for PF2e, with GM-configured objectives, Awareness Points, party and personal Edge Points, group or individual obstacle progress, and optional Global Progress Clock support for Awareness.
- Added manual, critical-failure, and Awareness-triggered complications. A complication can be a narrative GM prompt or a blocking obstacle assigned to the triggering PC or a PC chosen by the party.
- Edge Points can upgrade a failed or critical-failed Infiltration check to a success, remove its Awareness, and resolve a completed complication.
- Added an opt-in campaign-clock integration that advances Foundry world time by a configurable duration after each Infiltration round; it defaults to 10 minutes.

## 0.8.18 — 2026-11-06

- Added a GM-configured **Manual Mode** for Influence encounters. Player panels remain an information dashboard for targets, discoveries, participant selection, earned outcomes, and confirmed effective approaches while table rolls stay at the table and the GM records Influence Points manually.
- Manual Mode blocks stale player check requests, preserves all GM tracking controls, and leaves Research, Chase, Skill, and Starship encounter automation unchanged.

## 0.8.17 — 2026-10-28

- Added a persistent player-facing **Your Action** dock at the top of every encounter tracker. Approved checks now expose their **Roll** or **Submit Final Result** control above the encounter detail and remain visible while the player scrolls.
- Kept player-owned rolls public for Influence, Chase, Research, Skill, and Starship encounters, while Discovery checks remain GM blind. The tracker now clearly distinguishes a roll awaiting a Hero Point decision from a completed submission.
- Added GM recovery controls for pending player checks, including manual resolution, reopening a player roll, forgetting a stuck request, and canceling it.

## 0.8.16 — 2026-10-27

- Fixed typed DC adjustments stacking incorrectly. Circumstance, status, and item adjustments now use Pathfinder 2e stacking rules, while untyped adjustments continue to stack.

## 0.8.15 — 2026-10-27

- Fixed long encounter trackers clipping player-visible rewards, boons, and other content below the application window. The tracker now uses a native V14 scroll region while keeping the editor and manager layouts unchanged.

## 0.8.14 — 2026-10-25

- Migrated the encounter tracker and manager to Foundry v14's native ApplicationV2 framework, including native tabs and action dispatch.
- Migrated legacy dialogs to DialogV2 while preserving check adjudication, custom modifiers, Lore selection, numeric cancellation, and unsaved-change protection.
- Removed the deprecated chat-render hook and corrected button wrapping in the native windows.
- Added regression coverage for native actions, subsystem switching, dialog cancellation, Lore selection, target configuration, and unsaved edits. Verified locally in PF2e and SF2e, with additional user testing in Staging.

## 0.8.13 — 2026-10-23

- Extended the quiet player-facing **Now resolving: PC → target** status to Chase, Research, Skill, and Starship encounter requests while the GM adjudicates them.

## 0.8.12 — 2026-10-22

- Fixed the Influence Encounters sidebar modifying Foundry's shared Journal directory tree, which could hide normal Journal folders and Campaign Codex categories. The encounter sidebar now filters its own copy while preserving native Folder and JournalEntry documents.
- Added a regression test covering repeated renders, normal Journal folders, and empty encounter folders.

## 0.8.11 — 2026-10-21

- Fixed **Reset Actions** persistence. Foundry now removes stale acted-PC keys from the private encounter Journal record instead of merging them back into an empty reset state.
- Fixed player-proposed Influence checks crashing when no configured **Any Lore** entry is present.

## 0.8.10 — 2026-10-21

- Rebuilt the GM encounter directory on Foundry VTT v14's native `JournalEntry` and `Folder` documents. Encounter folders now use Foundry's own collapse state, context menu, sorting, and drag-and-drop movement rather than module-managed imitations.
- Existing encounter records and folders migrate automatically the first time a GM opens an updated world. The prior world-setting payload remains as a player synchronization and rollback-safe cache.
- Kept the player-facing active-encounter sidebar focused on the current encounter while reserving native folder administration for GMs.

## 0.8.9 — 2026-10-21

- Added an Influence-only **Threshold Outcomes** policy. GMs can now keep earned boons, consequences, and threshold text hidden from players until the encounter ends.
- Hidden-outcome encounters continue to show Influence Point changes, while reward cards and player check-log reward details remain GM-only.
- Added the GM-only, confirmed **Reveal Outcomes Now** control for an active or paused Influence encounter, along with a player-facing outcome summary card.
- Ending a hidden-outcome Influence encounter now reveals its final results through the published Journal record and a final chat summary.
- Player clients can keep their own Influence-target selection and see their personal PC/target cinematic pairing, while the GM retains the shared adjudication spotlight.

## 0.8.8 — 2026-10-21

- Fixed encounter-directory folders: the native-style folder header is now a real control, collapsed folders actually hide their contents, and drag targets are delegated safely across directory rerenders.
- Calculated Starship victories and defeats now lock out further crew actions, announce the result in chat, and offer the GM **End & Publish** to finish the encounter and create its Journal record.
- Starship Journal records are correctly titled **Starship Encounter** rather than **Influence**.

## 0.8.7 — 2026-10-16

- Fixed active legacy encounters whose stale lifecycle label prevented the native sidebar **Pause** command and player check controls from working.
- Pausing now reliably closes the tracker on every client instead of immediately reopening it through a settings refresh; **Resume** restores the active tracker.
- Fixed player-facing Chase Overcome skill availability, including trained Lore and Esoteric Lore checks.
- Fixed the left canvas encounter control so it opens a tracker that is not already on screen.
- Ending an encounter now clears the active-encounter setting, preventing future stale-state conflicts.

## 0.8.6 — 2026-10-16

- Fixed published Chase text imports whose `OBSTACLE` headings omit an obstacle level or include hidden PDF layout characters.
- Imported Chase obstacles now recognize configured Fortitude, Reflex, and Will saves as the acting PC's real PF2e save statistics.
- Interpreted published **any Lore** checks as every trained Lore possessed by the acting PC, using the encounter's configured DC.

## 0.8.5 — 2026-10-14

- Made **Perception** a consistent GM-configurable option across every encounter type, including Starship activity skill lists. It uses each PC's actual Perception statistic even though PF2e and SF2e store it outside the ordinary skills collection.
- Clarified the Starship activity editor guidance for adding Perception.

## 0.8.4 — 2026-10-07

- Chase obstacles can now configure **Gunner - Attack** checks. These use the acting PC's base Simple Ranged weapon statistic for ship gunnery—Dexterity, level, and Simple Weapon proficiency—without applying a personal weapon or its runes.

## 0.8.3 — 2026-10-07

- Repaired encounter-directory folders: native collapse/expand actions work reliably, folder moves immediately rerender and synchronize, and the encounter context menu now includes **Move to Folder** as a direct fallback to drag-and-drop.
- Extended the SF2e cinematic starship encounter: configurable linked friendly/hostile ships, selectable fallback art, named optional count-up/countdown/points trackers, calculated or GM-decided outcomes, player-facing explicit/vague/hidden ship stats, shield maximums and regeneration, and configurable Lore/attack options for crew activities.

## 0.8.2 — 2026-10-07

- Turned Beat the Clock Chases into a true timed-escape mode: no pursuit subject, active obstacle progression only, a required round limit, and a Time Expired result if the final obstacle is not cleared in time.
- Beat the Clock’s GM editor now hides quarry/pursuer-only settings and defaults a blank round limit to three rounds.
- Added Beat the Clock countdown context to trackers and sidebar, with neutral time-remaining updates and a two-panel cinematic presentation.

## 0.8.1 — 2026-10-07

- Reworked player Discovery and Influence pickers: players now propose trained statistics from their own sheet rather than receiving a pre-filtered answer key. Known working skills appear above a divider; other trained skills remain available below it for table adjudication.
- Treat Perception as a universally rollable PF2e/SF2e statistic even though it is not stored in the ordinary skills collection.
- A successful configured secret Discovery check now automatically reveals that Discovery skill for future checks. Successful configured Influence checks now similarly promote the skill to the known Influence list.
- Fixed cross-client state synchronization so a newly revealed Discovery or known Influence skill appears reliably for every player after Foundry receives the updated encounter setting.
- Invalid unlisted Influence approaches resolve as player-safe failures while still allowing GMs to apply a creative approach manually when appropriate.

## 0.8.0 — 2026-10-07

- Expanded the SF2e Starship encounter prototype with round-by-round crew role claims, player-owned action selection, GM adjudication, updated Gunner actions and weapon-strike rolls, ship Actor/token art, configurable player-facing ship-stat visibility, named count-up/countdown/points trackers, calculated or GM-decided outcomes, manual ship and tracker adjustments, and player-safe enemy damage states.
- Preserved the established encounter tracker presentation while adding Starship content; a full V2 tracker migration remains deferred until it can match the existing UI exactly.

## 0.7.9 — 2026-10-06

- Added per-source, target, obstacle, and challenge Esoteric Lore controls. Mark a subject as Esoteric Lore Relevant, then optionally mark it as involving monsters, haunts, or curses.
- Relevant subjects receive editable Esoteric Lore check entries. A PC with Diverse Lore can use the same Esoteric Lore statistic on a subject outside those subjects with a required −2 circumstance penalty; the GM sees and applies that penalty during adjudication.

## 0.7.8 — 2026-10-06

- Research sources can now link to a dropped Actor or Token. The source preserves its configured research mechanics while adopting the linked Actor's name and portrait; a GM can unlink it later without losing the copied display data.

## 0.7.7 — 2026-09-30

- Removed the manifest system restriction so Foundry and Forge can make the module available in any game system. The Starship encounter prototype remains designed for SF2e; the existing Influence, Research, Chase, and Skill tools remain designed for PF2e-compatible systems.

## 0.7.6 — 2026-09-30

- Added a Starfinder 2e cinematic starship-encounter prototype: configurable crew roles and actions, hidden difficulty descriptors, GM-adjudicated requests, a round countdown, public gunner attack results, player-safe enemy-damage states, and GM manual controls for countdown and ship damage.
- Starship encounters now let the GM link either combatant to any Actor in the world’s `Ships` folder, or drag an Actor or Token directly onto its card. Linking copies only the Actor’s name and portrait; all encounter HP, shields, AC, and other mechanics remain independently configured.
- Declared SF2e 1.5.1+ compatibility alongside PF2e.

## 0.7.5 — 2026-09-29

- Pausing an encounter now closes its tracker window for the GM and every player client while preserving the paused encounter for later resumption.
- Added an Open for Players control to the active GM tracker. It reopens the tracker for connected non-GM users who own a participating PC.

## 0.7.4 — 2026-09-29

- Fixed the optional Remote Highlight UI integration to spotlight the left canvas Influence Encounter control rather than the right-side encounter directory tab.

## 0.7.3 — 2026-09-29

- Added an optional Remote Highlight UI integration that guides connected owners of participating PCs to the Influence Encounter sidebar tab whenever an encounter is activated or resumed.
- Added an optional file-picked cinematic background for each Research source. Source-specific background art now appears whenever that source is selected; blank source backgrounds fall back to the encounter default.
- Player-side Research source selection now updates the cinematic backdrop for that player.

## 0.7.2 — 2026-09-17

- Moved the Influence Encounters sidebar button directly below Foundry's Journal tab, matching the D&D module's placement.

## 0.7.1 — 2026-09-15

- Added an optional player-facing list of available checks for each Research source, independent Research DC visibility controls, and per-check guidance text for explaining how each skill applies.

## 0.7.0 — 2026-09-15

- Added automatic encounter opening for all connected users on activation and resume, plus recovery after reconnecting or refreshing during an active encounter.
- Added base and party-balanced Chase Point requirements with whole-chase recalculation for the configured party size.
- Added current character modifiers to check selection, an optional all-participants-acted advancement prompt, manual Chase victory/failure controls, standardized check labels, and a level-based DC reference grid.

## 0.6.1 — 2026-09-12

- Added per-challenge text parsing for Skill Encounters, including challenge headings, check DCs, descriptions, and special circumstances.

## 0.6.0 — 2026-09-12

- Added shared-pool and individual-PC scoring modes for Skill Encounters, including editable scores, per-PC roll awards, tracker/sidebar display, undo, duplication resets, and Journal summaries.
- Added a GM Decides victory mode that removes the automatic point threshold and provides GM controls to declare success or failure manually.

## 0.5.1 — 2026-09-12

- Fixed Chase subject positions falling back to the first obstacle when older or restored state lacked a runtime position.
- Draft and duplicated Chases now synchronize the subject's runtime position to its configured starting obstacle, with both positions clamped to the available obstacle list.
- Replaced ambiguous zero-based position inputs with named obstacle dropdowns and added an editable Current Subject Obstacle control.

## 0.5.0 — 2026-09-12
- Added a whole-chase text parser for published obstacle headings, levels, Chase Points, shared DCs, Overcome options, and descriptions.
- Added the six-obstacle `Abeo's Market Chase` sample as an editable chase template.
- Added Skill Encounters as a fourth subsystem. Parties select from reusable challenges, make configured skill checks once per PC per round, and accumulate shared Skill Points before a configurable round limit; reaching the goal wins automatically, while finishing the final round short of the goal records failure.
- Added Skill Encounter configuration, challenge artwork and descriptions, challenge-specific checks and circumstances, exact/relative/hidden DC presentation, manual SP controls, optional Global Progress Clock synchronization, player/GM tracker and sidebar support, chat outcomes, logging, pause/resume, duplication, and Journal publication.
- Renamed the Chase action to “Roll to Overcome” in both the encounter window and sidebar.
- Added PF2e-style outcome colors to subsystem result cards: green for critical success, blue for success, orange for failure, and red for critical failure.
- Added a persistent, serialized GM check-request queue with duplicate prevention, explicit adjudicate/cancel controls, requester confirmations, and automatic cancellation of stale requests when another PC overcomes the obstacle.
- Added Chase progress announcements when the party overcomes an obstacle without yet winning, including quarry catch-up and pursuer lead messages.
- Standardized newly added player-facing punctuation on em dashes.
- Added optional per-PC maximum RP limits and per-PC source availability for Research encounters. Research awards now track each participant's contribution by source, enforce personal caps, and automatically exhaust that source for the affected PC only.
- Added a GM-facing per-source participant ledger with editable RP contributions and access states. Manual contribution changes keep the source and encounter totals synchronized.
- Extended Research text parsing to recognize “Maximum RP” and common “Maximum RP per PC” forms.
- Fixed duplicated Research encounters retaining accumulated shared, source, or per-PC progress.

## 0.4.0 — 2026-09-08

- Added the Chase Down catch victory condition and public “You caught…” notification. Chase victories can now show a full-screen, image-backed splash with customizable headline, either automatically or from a GM-only trigger in the tracker.
- Added an optional Chase setting that obscures future obstacles from players. Players see completed and active obstacles only, receive relative quarry/pursuer position text instead of an exact location, and get non-spoiling movement updates in chat.
- Changed the active encounter tracker's Manage button to Edit Encounter; it now opens the active encounter directly in its editor instead of opening the full encounter manager.
- Added explicit Chase Subject pace, starting obstacle, and Before/After Party turn-order controls. The active tracker marks the subject's current obstacle and announces each subject movement in chat when the GM advances the round.
- Players who own multiple participating PCs can now select any eligible PC directly from the encounter sidebar. After a check, the client automatically selects the next owned PC who has not acted instead of remaining stuck on the character who just acted.
- Changed Duplicate to create a clean new draft. Chase copies now select obstacle 1, reset runtime progress and logs, and preserve all configured obstacles, subject data, artwork, checks, and circumstances.
- Fixed newly activated Chases opening on the most recently added or edited obstacle; draft Chases now begin at their first incomplete obstacle, and adding later obstacles no longer changes the runtime position.
- Fixed dropping an Actor onto the persistent Chase Subject also propagating into an obstacle drop handler and overwriting the first obstacle's name and image.
- Added a persistent Chase Subject with role, name, nickname, Actor drag-and-drop linking, and file-picked artwork, plus an overall chase description and cinematic background. Chase presentations now show the acting PC, current obstacle image, and persistent subject in a three-panel composition.
- Added a Chase Circumstances tab for reusable global or obstacle-specific bonuses, penalties, and DC adjustments. Configured circumstances appear as optional checkboxes when the GM adjudicates a matching Overcome check and can be limited to particular statistics.
- Added Fortitude, Reflex, and Will saves to the Chase Overcome picker with their correct PF2e statistic slugs; Lore Overcome checks continue to default to the level-based Easy DC (standard DC minus 2).
- Added the first Chase subsystem prototype with ordered obstacles, per-obstacle Chase Points, PF2e degree-of-success awards, no CP carryover, round/action tracking, pass/unable penalties, manual CP controls, pause/resume, undo, and automatic obstacle transitions.
- Added configuration fields for Chase Down, Run Away, Beat the Clock, Competitive, and Custom chase designs, plus deterministic opponent pacing, configurable round limits and outcomes, and exact/relative/hidden Overcome DC presentation.
- Added the five-obstacle `Where Is the Governor?` Season of Ghosts sample chase with all published Overcome checks, DCs, descriptions, and situational modifiers.
- Added Chase-aware player and GM tracker, sidebar, chat results, check log, victory/failure notices, and Journal publication.

## 0.3.0 — 2026-09-07

- Critical-failure IP losses that drop a target below a threshold now post a separate public Reward Lost card after the negative Influence Point notice.
- Fixed existing Global Progress Clock labels failing to repaint on player clients after an encounter nickname was changed.
- Added encounter-specific PC and target nicknames for compact display in the tracker, sidebar, cinematic portraits, chat cards, logs, and published summaries without changing linked Actor names.
- Shortened Influence progress-clock labels to each target's nickname or name instead of prefixing every clock with the encounter name.
- Extended optional Global Progress Clocks support to Influence encounters, with one public IP clock per target that remains visible while the encounter is active or paused and is cleaned up when its target or encounter is removed.
- Influence threshold rewards now receive their own public Reward Earned chat card, separate from the Influence Point result notice and limited to player-visible reward details.
- Concealed subsystem check DCs and success margins on player-facing PF2e roll cards while retaining public Influence rolls and their degree of success.
- Restored GM and player encounter-sidebar interaction by explicitly enabling pointer events on the custom Foundry sidebar panel.
- Fixed the Chat sidebar disappearing on the first switch away from the Influence sidebar by preserving Foundry's required sidebar-content classes.
- Fixed the same first-switch failure by allowing Foundry's tab handler to run before the Influence sidebar cleanup.
- Private Discovery revelation cards now have distinct blue module styling and omit the redundant visible recipient line while remaining privately delivered.
- Result notices now use Foundry's normal OOC message style plus a durable outer-message marker and high-contrast green treatment.
- Influence and Research result cards now use distinct result styling and carry no unnecessary recipient metadata; the redundant GM-only Discovery summary card was removed.
- GM point adjustments now refresh player clients immediately.
- Successful Discovery choices are persisted until resolved, restored after player reconnects, and can be completed manually by the GM from the check log.
- Failed Discovery checks now post a public chat card stating that the acting PC learned nothing new about the target.
- Committing a check request now updates the shared cinematic portraits to its PC and target and posts a public chat acknowledgment naming the requested action and skill.
- Existing Influence targets can now be linked or relinked by dropping an Actor or Token onto their cards; this updates identity and art while preserving encounter mechanics, with an option to unlink later.
- New Research encounters begin with First through Fourth Discovery at 2, 4, 6, and 8 RP.
- Saving now refreshes the open editor so updated Discovery threshold names and RP values appear immediately.
- Selecting a Lore skill now automatically checks its Lore checkbox.
- Fixed Research sources disappearing from the Skills tab after saving source details.
- Research editors now omit the inapplicable Weakness & Strength tab and label their results tab Discoveries.
- Removed the generated placeholder NPC from new multi-NPC encounters; their first target must now be added explicitly through drag-and-drop or Add Influence Target.
- Added the Research subsystem with shared Research Points, timed research intervals, multiple independently capped/hidden/exhausted sources, source-specific skill DCs and degree-of-success awards, and encounter-wide discovery thresholds.
- Added Actor, Item, Journal, and Journal-page drag-and-drop for Research sources, plus source-text parsing and manual source/threshold editing.
- Added the complete `Researching the Eighth` sample encounter, including its eight sources, 24 RP discovery ladder, source requirements, and special critical-failure penalty.
- Fixed hidden Research sources remaining visible in the GM-facing active tracker after editing and resuming an encounter; selection now falls back to a visible source.
- Added optional Global Progress Clocks integration for Research encounters. An enabled shared-RP tracker stays visible while active or paused, updates with Research progress, and is removed when completed, deleted, or switched off.
- Added PF2e level-based automatic skill DCs. New and otherwise untouched checks follow the encounter level, Lore defaults to the Easy adjustment, and manually edited DCs are preserved.
- Expanded the skill picker with common Lore skills plus searchable specialization dialogs for deity, creature, organization, settlement, terrain, and food or drink Lore.

## 0.2.0 — 2026-09-03

- Added saved pause/resume support. GMs can pause or resume encounters from the tracker, manager, or Influence sidebar context menu; paused encounters hide the cinematic presentation, prevent new checks, preserve all progress, and mark their Journal record and UI entries as `(Paused)`.
- Added editable PF2e skill pickers and a per-NPC text parser for published Background, Appearance, Personality, Discovery/Influence DCs, thresholds, rewards, Resistances/Strengths, and Weaknesses.
- Changed the ApplicationV2 editor to save in place and added a three-choice unsaved-changes warning when a modified encounter is closed.
- Added true per-NPC Influence Points, Discovery and Influence skills, DCs, weaknesses, resistances, thresholds, and rewards.
- Added GM-only Background and Personality notes plus player-visible Appearance text for each influence target.
- Added structured cross-NPC roll modifiers, DC adjustments, limited-use effects, manual IP rewards, and narrative rewards.
- Added the five-target Peace Talks sample encounter.
- Updated the tracker, check log, discoveries, and Journal publication for multi-NPC encounters.
- Migrated the encounter editor to Foundry's ApplicationV2 framework and native theme variables.
- Fixed active-encounter deletion so it ends and publishes the encounter, clears the active state, and releases the cinematic display.
- Added editor drop zones for participating PCs and influence targets dragged from the Actor directory or canvas, preserving Actor links, names, and prototype-token/actor images.
- Removed the generated encounter-name placeholder target once real Actor-linked NPCs are added, preventing a false encounter-wide Skills section.
- Replaced typed image-path fields with Foundry file pickers for encounter images, cinematic backgrounds, and NPC portraits.
- Enlarged both Actor drop zones into full-width rounded panels with prominent dashed outlines and drag-over highlighting.
- Added player-private acting-PC and target selections, restricted acting-PC choices to Owner-level characters, and made current-phase acted status prominent in the encounter window and player sidebar.

## 0.1.6 — 2026-09-02

- Added a Foundry-style Influence Encounter sidebar with folders, search, drag-and-drop organization, and context menus.
- Added encounter and folder creation/configuration dialogs that follow Foundry's interface conventions.
- Added encounter duplication and portable JSON import/export.
- Added selectable party participants and drag-and-drop NPC influence targets.
- Added cinematic PC/NPC portrait presentation, optional background images, and canvas blur.
- Added per-check logging, player-safe Discovery outcomes, discoveries, and threshold-boon details.
- Added GM narrative modifiers, manual Influence Point adjustment, phase reversal, and functional undo.
- Corrected Discovery checks so they never award Influence Points.
- Limited Lore choices to Lore skills present on the acting character's sheet.
- Added participant buttons for requesting checks without selecting a token.
- Added Journal-backed encounter records and player-facing publication at encounter end.
- Added application theming that follows Foundry's Browser Default, Dark, and Light settings.
- Corrected the editor form structure and restored reliable editing and saving.
