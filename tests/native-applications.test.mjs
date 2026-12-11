import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../scripts/influence-encounters.js", import.meta.url), "utf8");
const moduleId = "influence-encounters";
const between = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
class ApplicationV2 {
  static RENDER_STATES = { CLOSING: -2 };
  _configureRenderParts() { return structuredClone(this.constructor.PARTS); }
  _configureRenderOptions() {}
  async close() { this.closed = true; return this; }
}
const mixin = Base => Base;
let encounter = { subsystemType: "influence" };
const Tracker = new Function("ApplicationV2", "HandlebarsApplicationMixin", "MODULE_ID", "Store",
  `${between("class InfluenceTracker extends", "function renderCinematicHud(")}\nreturn InfluenceTracker;`
)(ApplicationV2, mixin, moduleId, { get: () => encounter });
const Manager = new Function("ApplicationV2", "HandlebarsApplicationMixin", "MODULE_ID",
  `${between("class EncounterManager extends", "class EncounterEditor extends")}\nreturn EncounterManager;`
)(ApplicationV2, mixin, moduleId);

test("every tracker and manager template action is registered with native dispatch", async () => {
  for (const [App, templates] of [[Tracker, ["tracker", "starship-tracker"]], [Manager, ["manager"]]]) {
    const app = new App();
    const event = { currentTarget: { dataset: {} } };
    for (const template of templates) {
      const html = await readFile(new URL(`../templates/${template}.hbs`, import.meta.url), "utf8");
      for (const [, action] of html.matchAll(/data-action="([^"]+)"/g)) {
        if (action === "tab") continue; // ApplicationV2 supplies native tab dispatch.
        const handler = App.DEFAULT_OPTIONS.actions[action];
        assert.equal(typeof handler, "function", `${template}: ${action}`);
        const target = { dataset: { action, id: "clicked-record" } };
        app._action = (actualEvent, actualTarget) => {
          assert.equal(actualEvent, event);
          assert.equal(actualTarget, target, "use the clicked control, not the delegated event root");
        };
        handler.call(app, event, target);
      }
    }
  }
});

test("approved checks expose an automatic player roll and final-submit state", () => {
  const checks = new Function(
    "game", "participantDisplayName", "starshipShip", "starshipActivityFor", "targetDisplayName", "PLAYER_ROLL_STATES",
    `${between("function playerRollChecks", "function starshipTrackerContext")}
return playerRollChecks;`
  )(
    { user: { id: "player", isGM: true }, actors: { get: id => ({ id, name: "Testy" }) } },
    (_encounter, actor) => actor.name,
    () => null,
    () => null,
    target => target?.name ?? "Target",
    new Set(["awaiting-player-roll", "awaiting-final-result"])
  );
  const encounter = {
    npcs: [{ id: "npc", name: "Lanekar" }],
    pendingChecks: [
      { id: "roll", requesterId: "player", actorId: "actor", npcId: "npc", status: "awaiting-player-roll", approval: { skill: { label: "Diplomacy" } } },
      { id: "submit", requesterId: "player", actorId: "actor", npcId: "npc", status: "awaiting-final-result", approval: { skill: { label: "Society" } } }
    ]
  };
  const [roll, submit] = checks(encounter);
  assert.deepEqual({ canRoll: roll.canRoll, canSubmit: roll.canSubmit }, { canRoll: true, canSubmit: false });
  assert.deepEqual({ canRoll: submit.canRoll, canSubmit: submit.canSubmit }, { canRoll: false, canSubmit: true });
});

test("player turn rail stays above encounter detail", async () => {
  const html = await readFile(new URL("../templates/tracker.hbs", import.meta.url), "utf8");
  const rail = html.indexOf('class="player-turn-rail"');
  const nav = html.indexOf("tracker-tabs", rail);
  const content = html.indexOf('class="tracker-content"', rail);
  assert.ok(rail >= 0, "tracker supplies a persistent player turn rail");
  assert.ok(rail < nav && nav < content, "the turn rail leads tabs and encounter detail");
  const css = await readFile(new URL("../styles/influence-encounters.css", import.meta.url), "utf8");
  assert.match(css, /\.player-turn-rail \{ position: sticky;/);
  assert.match(css, /\.influence-tracker\.player-view \.encounter-header/);
});

test("player controls lead encounter content and undo is limited to resolved checks", async () => {
  const trackerTemplate = await readFile(new URL("../templates/tracker.hbs", import.meta.url), "utf8");
  assert.ok(trackerTemplate.indexOf('class="player-turn-rail"') < trackerTemplate.indexOf('class="npc-status-list"'),
    "players reach their action controls before target and encounter detail");
  assert.match(trackerTemplate, /Undo Last Check/);
  assert.match(source, /function isCheckSnapshot\(entry\)/);
  assert.match(source, /reverse\(\)\.find\(isCheckSnapshot\)/);
  assert.match(source, /function restoreLastCheck\(encounter, entry\)/);
  assert.match(source, /function discardUndoneCheckRequest\(encounter, entry\)/);
  assert.match(source, /discardUndoneCheckRequest\(encounter, entry\)/);
  assert.match(source, /kind: "check"/);
});

test("GM controls prioritize progress and compact recovery actions", async () => {
  const trackerTemplate = await readFile(new URL("../templates/tracker.hbs", import.meta.url), "utf8");
  const css = await readFile(new URL("../styles/influence-encounters.css", import.meta.url), "utf8");
  assert.match(trackerTemplate, /class="gm-command-bar"/);
  assert.match(trackerTemplate, /data-action="open-gm-tools"/);
  assert.match(trackerTemplate, /class="pending-check-more"/);
  assert.match(source, /function openGMTools\(tracker, encounter\)/);
  assert.match(source, /window: \{ title: "GM Tools" \}/);
  assert.match(css, /\.influence-tracker \.gm-command-bar/);
});

test("Infiltration hides future obstacles while keeping completed and current obstacles visible to players", async () => {
  const visibility = new Function(
    `${between("function infiltrationProgress", "function infiltrationActorObjective")}
return { infiltrationObstacleComplete, infiltrationObstacleVisibleToPlayer, advanceInfiltrationObstacle };`
  )();
  const encounter = {
    activeNpcId: "current",
    infiltration: { hideFutureObstacles: true },
    npcs: [
      { id: "completed", points: 2, maximumPoints: 2, infiltrationScope: "group" },
      { id: "current", points: 0, maximumPoints: 2, infiltrationScope: "group" },
      { id: "future", points: 0, maximumPoints: 2, infiltrationScope: "group" }
    ]
  };
  assert.equal(visibility.infiltrationObstacleVisibleToPlayer(encounter, encounter.npcs[0]), true);
  assert.equal(visibility.infiltrationObstacleVisibleToPlayer(encounter, encounter.npcs[1]), true);
  assert.equal(visibility.infiltrationObstacleVisibleToPlayer(encounter, encounter.npcs[2]), false);
  encounter.npcs[1].points = 2;
  visibility.advanceInfiltrationObstacle(encounter, "", "current");
  assert.equal(encounter.activeNpcId, "future", "completion advances the revealed obstacle");
  encounter.infiltration.hideFutureObstacles = false;
  assert.equal(visibility.infiltrationObstacleVisibleToPlayer(encounter, encounter.npcs[2]), true);
  const editor = await readFile(new URL("../templates/editor.hbs", import.meta.url), "utf8");
  assert.match(editor, /name="infiltration\.hideFutureObstacles"/);
  assert.match(source, /infiltration\.hideFutureObstacles = infiltration\.hideFutureObstacles !== false/);
});

test("approved player rolls use PF2e's native visible-or-blind card and preserve reroll tracking", async () => {
  const approvedRoll = between("async function openApprovedPlayerRoll", "function reportPlayerRoll");
  assert.match(approvedRoll, /messageMode:\s*request\.type === ["']discovery["'] \? ["']blind["'] : ["']public["']/);
  assert.match(approvedRoll, /skipDialog:\s*true/);
  assert.match(approvedRoll, /approvedPlayerRollsInFlight/);
  assert.match(approvedRoll, /approvedPlayerRollRequest\(payload\)/);
  assert.doesNotMatch(approvedRoll, /reportPlayerRoll\(/,
    "the native ChatMessage hook is the only initial-result reporting path");
  assert.match(source, /openApprovedPlayerRoll\(payload\)\.catch/);
  const rerollTracking = between("async function trackPlayerRollMessage", "Hooks.on(\"preDeleteChatMessage\"");
  assert.match(rerollTracking, /Object\.values\(Store\.all\(\)\)/);
  assert.match(rerollTracking, /message\.rolls\?\.at\(-1\)/);
  assert.doesNotMatch(rerollTracking, /chatMessageAuthorId\(message\) !== game\.user\.id/,
    "the pending-check owner can report a reroll even when PF2e preserves a GM-authored card");
  assert.match(rerollTracking, /const actorId = message\.actor\?\.id \?\? message\.speaker\?\.actor/);
  assert.match(rerollTracking, /if \(actorId && request\.actorId && actorId !== request\.actorId\) return;/,
    "a pending-check link still verifies the roll's actor");
  assert.match(source, /Hooks\.on\(["']preDeleteChatMessage["']/);
  assert.match(source, /Hooks\.on\(["']updateChatMessage["']/);
  assert.match(source, /check:reroll/);
  assert.match(source, /messageId: message\.id, recordedAt: Number\(message\.timestamp\) \|\| Date\.now\(\), autoSubmit \}/,
    "a genuine native reroll auto-submits after its serialized record is current");
  assert.match(source, /payload\.autoSubmit\) return resolveSubmittedPlayerRoll/);
  assert.match(source, /const pendingPlayerRollUpdateQueues = new Map\(\);/,
    "player-roll writes are serialized by pending check");
  const trackerTemplate = await readFile(new URL("../templates/tracker.hbs", import.meta.url), "utf8");
  assert.match(trackerTemplate, /Keep this result, or use one Fortune effect from the chat card/);
  assert.match(trackerTemplate, /> Keep Result</);
  assert.match(trackerTemplate, /Roll \{\{skillLabel\}\} now/);
  assert.match(source, /const playerTurnStatus/);
});

test("only actual Fortune replacements auto-submit an approved player roll", () => {
  const hasFortuneReplacement = new Function("rollMessageOptions", `${between("function hasFortuneReplacement", "async function trackPlayerRollMessage")}\nreturn hasFortuneReplacement;`)(message => {
    const options = message?.flags?.pf2e?.context?.options ?? [];
    return Array.isArray(options) ? options : [];
  });
  assert.equal(hasFortuneReplacement({ rolls: [{}], flags: { pf2e: { modifiers: [] } } }), false);
  assert.equal(hasFortuneReplacement({ rolls: [{}, {}], flags: { pf2e: { modifiers: [] } } }), true);
  assert.equal(hasFortuneReplacement({ rolls: [{}], flags: { pf2e: { modifiers: [{ slug: "hero-bonus-points" }] } } }), true);
  assert.equal(hasFortuneReplacement({ rolls: [{}], flags: { pf2e: { context: { options: ["check:reroll:mythic-points"] }, modifiers: [] } } }), true,
    "native Mythic Rewrite Fate replacements are Fortune effects");
  const createdReroll = between('Hooks.on("createChatMessage"', 'Hooks.on("updateChatMessage"');
  assert.match(createdReroll, /const fortuneReplacement = hasFortuneReplacement\(message\);/);
  assert.match(createdReroll, /fortuneReplacement \? pendingRerollRequests\.get\(actorId\) : ""/,
    "every native Fortune replacement can recover its pending check");
  assert.match(createdReroll, /autoSubmit: fortuneReplacement/,
    "every native Fortune replacement auto-submits through the shared player-roll pipeline");
  const updatedReroll = between('Hooks.on("updateChatMessage"', 'Hooks.on("canvasReady"');
  assert.doesNotMatch(createdReroll, /chatMessageAuthorId\(message\) !== game\.user\.id/,
    "the request owner tracks a replacement card even if PF2e leaves its author as the GM");
  assert.doesNotMatch(updatedReroll, /chatMessageAuthorId\(message\) !== game\.user\.id/,
    "the request owner tracks an updated replacement card even if it has a different author");
  assert.match(updatedReroll, /const fortuneReplacement = hasFortuneReplacement\(message\);/);
  assert.match(updatedReroll, /changed\.rolls \|\| fortuneReplacement/,
    "a Mythic replacement flag update auto-submits even when PF2e omits changed.rolls");
});

test("newer Fortune results cannot be overwritten by a stale roll record", () => {
  const pipeline = new Function(`${between("function playerRollRecordedAt", "const pendingPlayerRollUpdateQueues")}
return { shouldStorePlayerRoll };`)();
  const current = { total: 12, degree: 1, messageId: "original", recordedAt: 100 };
  assert.equal(pipeline.shouldStorePlayerRoll(current, { total: 25, degree: 2, messageId: "mythic", recordedAt: 200 }), true);
  assert.equal(pipeline.shouldStorePlayerRoll({ total: 25, degree: 2, messageId: "mythic", recordedAt: 200 }, { total: 12, degree: 1, messageId: "original", recordedAt: 100 }), false);
  assert.equal(pipeline.shouldStorePlayerRoll({ total: 12, degree: 1, messageId: "same", recordedAt: 100 }, { total: 25, degree: 2, messageId: "same", recordedAt: 100 }), true,
    "a replacement update on the same chat card still replaces its old result");
});

test("personal best Influence discoveries identify the acting PC for the table", () => {
  const resolveDiscovery = between("async function resolveDiscovery", "function discoveryOfferState");
  assert.match(resolveDiscovery, /\$\{participantDisplayName\(encounter, actor\)\}'s best Influence option —/);
  assert.doesNotMatch(resolveDiscovery, /Your best Influence option/);
});

test("creative approaches and recovery controls use the shared check pipeline", () => {
  assert.match(source, /speculativeAttemptSkills\(actor, npc, knownSkills\)/);
  assert.match(source, /if \(!skill && request\.proposed\) \{/,
    "every ordinary encounter type creates a GM-adjudicable fallback for an unlisted proposed skill");
  assert.match(source, /invalidAttempt: true/,
    "unlisted proposals carry a shared invalid state until the GM approves them");
  assert.match(source, /const creativeRequest = !!request\.proposed && skill\.invalidAttempt;/,
    "the approval dialog appears for each ordinary encounter type");
  assert.match(source, /known: \["influence", "chase", "infiltration"\]\.includes\(request\.type\) \? true : undefined/,
    "saved creative skills remain selectable in encounter types that show only known checks");
  assert.match(source, /function starshipProposalChoices\(actor, activity\)/);
  assert.match(source, /proposed: !!localSelection\.starshipProposed/);
  assert.match(source, /Treat <strong>\$\{esc\(skill\.label\)\}<\/strong> as valid for this check/);
  assert.match(source, /async function resolveCheckManually\(/);
  assert.match(source, /async function reopenPlayerRoll\(/);
  assert.match(source, /async function forgetPendingCheck\(/);
  const manualResolution = between("async function resolveApprovedCheckManually", "async function resolveCheckManually");
  assert.match(manualResolution, /requestedDegree !== null/);
  assert.match(manualResolution, /requestedDegree !== undefined/);
  assert.match(manualResolution, /degreeOfSuccess: degree, manual: true/);
  assert.doesNotMatch(manualResolution, /includes\(Number\(requestedDegree\)\) \? Number\(requestedDegree\)/,
    "a dismissed prompt must not coerce null into critical failure");
  const executeCheck = between("async function executeCheck", "async function offerDiscovery");
  assert.match(executeCheck, /skill\.invalidAttempt && request\.type !== "discovery"/,
    "an unapproved proposed skill resolves as a failure while discovery keeps its established blind-check behavior");
  assert.match(executeCheck, /request\.type !== "discovery" \|\| \(!skill\.invalidDiscovery && degree >= 2\)/,
    "successful Discovery checks receive a public sanitized result card");
  assert.match(executeCheck, /GM Adjudicated \$\{outcome\}/,
    "manual results are clearly identified without inventing a dice roll");
  assert.match(executeCheck, /messageMode:\s*request\.type === ["']discovery["'] \? ["']blind["'] : ["']public["']/,
    "directly resolved checks keep Discovery blind and all other checks public");
  const executeStarship = between("async function executeStarshipCheck", "async function executeCheck");
  assert.match(executeStarship, /messageMode:\s*["']public["']/,
    "directly resolved starship checks remain public");
});

test("infiltration lists configured checks before alternate skills even when not marked known", async () => {
  let dialog;
  class DialogV2 { constructor(options) { dialog = options; } render() {} }
  const requestCheck = new Function("DialogV2", "manualEncounterMode", "game", "canvas", "encounterParticipants", "canUserControlActor", "availableSkillsForActor", "knownConfiguredSkills", "speculativeAttemptSkills", "actorStatisticModifier", "targetDisplayName", "esc", "signed", "actorSkillChoices", "perceptionChoice", "esotericLoreState", "isAnyLoreSkill", "receiveCheckRequest", "SOCKET", `${between("async function requestCheck(", "async function openGMTestPlayerCheck(")}\nreturn requestCheck;`);
  const actor = { id: "pc", name: "PC" };
  const listed = [{ id: "society-id", slug: "society", label: "Society", known: false }, { id: "will-id", slug: "will", label: "Will", known: false }];
  const npc = { id: "obstacle", name: "Obstacle", influence: listed };
  const encounter = { id: "encounter", subsystemType: "infiltration", npcs: [npc] };
  const sent = [];
  const run = requestCheck(DialogV2, () => false, { user: { id: "player", isGM: false }, actors: { get: () => actor }, socket: { emit: (_name, payload) => sent.push(payload) } }, { tokens: { controlled: [] } }, () => [actor], () => true, (_a, skills) => skills, () => [], () => [], () => 5, n => n.name, s => s, n => `+${n}`, () => [{ slug: "acrobatics", label: "Acrobatics", rank: 0 }], () => null, () => null, () => false, () => {}, "module.influence-encounters");
  await run(encounter, "infiltration", actor.id, npc.id);
  assert.ok(dialog.content.indexOf("configured:society-id") < dialog.content.indexOf("Other skills"));
  assert.ok(dialog.content.indexOf("configured:will-id") < dialog.content.indexOf("Other skills"));
  assert.ok(dialog.content.indexOf("actor:acrobatics") > dialog.content.indexOf("Other skills"));
  dialog.buttons[0].callback(null, { form: { elements: { skill: { value: "actor:acrobatics" } } } });
  assert.equal(sent[0].proposed, true);
  assert.equal(sent[0].skillSlug, "acrobatics");
});

test("infiltration player presentation excludes GM obstacle notes and supports check guidance", async () => {
  const tracker = await readFile(new URL("../templates/tracker.hbs", import.meta.url), "utf8");
  const editor = await readFile(new URL("../templates/editor.hbs", import.meta.url), "utf8");
  const profile = tracker.split("{{#if isInfiltration}}{{#if isGM}}{{#if activeNpc.background}}")[1].split("{{else}}{{#if isSkill}}")[0];
  assert.match(profile, /\{\{activeNpc\.background\}\}<\/p>\{\{\/if\}\}\{\{\/if\}\}/);
  assert.match(profile, /\{\{#each overcomeChecks\}\}.*\{\{dcText\}\}.*\{\{label\}\}.*\{\{description\}\}/);
  assert.match(profile, /\{\{#if isGM\}\}\{\{#if activeNpc\.requirements\}\}/);
  assert.match(editor, /\{\{#if @root\.isInfiltration\}\}<label class="skill-guidance-field">/);
  assert.match(source, /isInfiltration && game\.user\.isGM\)\) && npc\.requirements/);
});

test("repeatable awareness complications fire once per crossed interval", async () => {
  const messages = [];
  const trigger = new Function("ChatMessage", "CONST", "esc", "promptSelect", "ui", `${between("async function triggerInfiltrationComplications(", "async function adjustInfiltrationResource(")}\nreturn triggerInfiltrationComplications;`)(
    { create: async data => messages.push(data), getWhisperRecipients: () => [] }, { CHAT_MESSAGE_STYLES: { OOC: 0 } }, value => value, async () => "disaster", { notifications: { info() {} } });
  const disaster = { id: "disaster", name: "Disaster", description: "Resolve", trigger: "awareness", repeatInterval: 5, scope: "triggering", resolution: "narrative", triggered: false };
  const encounter = { infiltration: { awareness: { points: 6 }, complications: [disaster] } };
  await trigger(encounter, { awareness: true, previousAwareness: 4 });
  assert.equal(messages.length, 1);
  assert.equal(disaster.triggered, false);
  encounter.infiltration.awareness.points = 16;
  await trigger(encounter, { awareness: true, previousAwareness: 6, criticalFailure: true });
  assert.equal(messages.length, 3);
  await trigger(encounter, { awareness: true, previousAwareness: 16 });
  assert.equal(messages.length, 3);
  await trigger(encounter, { manual: true });
  assert.equal(messages.length, 4);
});

test("legacy evacuation cues migrate without resetting encounter progress", () => {
  const migrate = new Function("indexedArray", `${between("function migrateEvacuationDisaster(", "function normalizeEncounterCollections(")}\nreturn migrateEvacuationDisaster;`)(value => Array.isArray(value) ? value : Object.values(value ?? {}));
  const avalanche = { id: "bef5a53947ac42c5", name: "Recent Avalanche", points: 1 };
  const infiltration = { awareness: { points: 12, thresholds: Array.from({length: 20}, (_, i) => ({ label: `Disaster at ${(i + 1) * 5} Awareness — GM reminder` })) }, complications: Array.from({length: 20}, (_, i) => ({ id: String(i), name: `Disaster! — cue ${String(i + 1).padStart(2, "0")}`, trigger: "manual", resolution: "narrative", description: "same", triggered: i < 2 })) };
  migrate({ npcs: [avalanche] }, infiltration);
  assert.equal(infiltration.awareness.points, 12);
  assert.equal(infiltration.complications.length, 1);
  assert.equal(infiltration.complications[0].repeatInterval, 5);
  assert.equal(infiltration.complications[0].trigger, "awareness");
  assert.equal(infiltration.awareness.thresholds.length, 0);
  assert.equal(avalanche.points, 1);
  assert.equal(avalanche.infiltrationCriticalFailureAwareness, 1);
  migrate({ npcs: [avalanche] }, infiltration);
  assert.equal(infiltration.complications.length, 1);
});

test("infiltration decides Edge before recording the result and triggering complications", () => {
  const execution = between("async function executeCheck(", "async function resolveDiscovery(");
  assert.ok(execution.indexOf('choice = await promptSelect(`Spend an Edge Point') < execution.indexOf("const correctionSnapshot = snapshot("));
  assert.ok(execution.indexOf('if (choice !== "none") { edgeOwner = choice; degree = 2; }') < execution.indexOf('const outcome = ["Critical Failure"'));
  assert.match(execution, /npc\.infiltrationCriticalFailureAwareness \?\? 2/);
  assert.match(execution, /logEntry\.edgeDecisionFinalized = true/);
});

test("Edge choice changes the final degree before any state is applied", async () => {
  const prefix = between("async function executeCheck(", "  const outcome = [\"Critical Failure\"");
  const make = new Function("Store", "participantDisplayName", "targetDisplayName", "encounterParticipants", "promptSelect", "esc", `${prefix}\nreturn { degree, edgeOwner }; }\nreturn executeCheck;`);
  const actor = { id: "pc", name: "PC" };
  const encounter = { id: "enc", activeEffects: [], npcs: [{ id: "obs", name: "Obstacle", influence: [{ id: "skill", slug: "survival", dc: 30 }] }], infiltration: { edgePoints: { party: 1, byActor: {} } } };
  const request = { type: "infiltration", npcId: "obs", skillId: "skill" };
  for (const [selection, expected] of [["party", 2], ["none", 1]]) {
    const run = make({ get: () => encounter }, (_e, a) => a.name, n => n.name, () => [actor], async () => selection, x => x);
    const result = await run(encounter, request, actor, encounter.npcs[0].influence[0], [], 0, { degreeOfSuccess: 1 });
    assert.equal(result.degree, expected);
    assert.equal(result.edgeOwner, selection === "party" ? "party" : "");
    assert.equal(encounter.infiltration.edgePoints.party, 1);
  }
});

test("Scene Carousel presentation uses its public API and keeps the cinematic fallback", async () => {
  const editor = await readFile(new URL("../templates/editor.hbs", import.meta.url), "utf8");
  assert.match(source, /function sceneCarouselApi\(\)/);
  assert.match(source, /game\.modules\.get\("scene-carousel"\)/);
  assert.match(source, /typeof api\.getBackdrops === "function"/);
  assert.match(source, /typeof api\.activate === "function"/);
  assert.match(source, /async function syncCarouselPresentation/);
  assert.match(source, /await sceneCarouselApi\(\)\.activate\(scene, backdropId\)/);
  assert.match(source, /if \(carouselPresentationReady\(encounter\)\) \{/);
  assert.match(source, /hud\.innerHTML = "";/, "a valid Carousel mapping removes the full-screen cinematic stage");
  assert.match(source, /await carouselSceneToActivate\.activate\(\)/, "a tied Scene is activated only after the GM's native confirmation dialog");
  assert.match(editor, /Scene Carousel Presentation/);
  assert.match(editor, /<label>Encounter Icon<\/label>/,
    "the editor distinguishes the compact encounter icon from cinematic imagery");
  assert.match(editor, /name="sceneCarousel\.mode"/);
  assert.match(editor, /\{\{#if isInfluence\}\}<fieldset><legend>Influence Phase Backdrops<\/legend>/,
    "phase selectors belong exclusively to Influence encounters");
  assert.match(editor, /\{\{#if showCarouselTargetBackdrops\}\}<fieldset><legend>\{\{carouselTargetBackdropLabel\}\}<\/legend>/,
    "each subsystem names its own actionable backdrop records");
  assert.match(editor, /name="sceneCarousel\.phaseBackdrops/);
  assert.match(editor, /name="sceneCarousel\.targetBackdrops/);
  assert.match(editor, /sceneCarousel\.objectiveBackdrops/);
  assert.match(editor, /sceneCarousel\.complicationBackdrops/);
  const carouselBackdrop = between("function carouselBackdropId", "function carouselPresentationReady");
  assert.match(carouselBackdrop, /encounter\.subsystemType === "influence" \? config\.phaseBackdrops/,
    "non-Influence encounters never fall back to stale Influence phase mappings");
  assert.match(source, /function carouselRecordBackdropSource\(encounter, record\)/,
    "record cards can resolve the Scene Carousel image selected for that record");
  assert.match(source, /thumbnail: carouselRecordBackdropSource\(encounter, npc\) \|\| npc\.image \|\| encounter\.image/,
    "record cards fall back from Carousel art to their own image and then the encounter icon");
  const tracker = await readFile(new URL("../templates/tracker.hbs", import.meta.url), "utf8");
  assert.match(tracker, /<header class="encounter-header"><img src="\{\{headerImage\}\}" alt="\{\{headerImageAlt\}\}">/,
    "the Chase header can use its encounter icon rather than an obstacle fallback icon");
  assert.match(tracker, /<img src="\{\{thumbnail\}\}" alt="">/,
    "record cards use their presentation thumbnail");
});

test("critical discovery offers preserve their exact encounter context and ignore blank configured skills", () => {
  const choices = between("function discoveryChoiceOptions", "async function collectDiscoveryChoices");
  assert.match(choices, /String\(skill\?\.slug \?\? ""\)\.trim\(\) && String\(skill\?\.label \?\? ""\)\.trim\(\)/,
    "lowest and highest DC discoveries ignore unfinished editor rows");
  const resolve = between("async function resolveDiscovery", "async function resumePendingDiscoveries");
  assert.match(resolve, /String\(skill\?\.slug \?\? ""\)\.trim\(\) && String\(skill\?\.label \?\? ""\)\.trim\(\)/,
    "resolution uses the same valid-skill filter as the player picker");
  assert.match(source, /collectDiscoveryChoices\(payload\.choices, payload\.actorId, \{ encounterId: payload\.encounterId, logEntryId: payload\.logEntryId \}\)/,
    "player discovery prompts retain the specific encounter and critical-success log entry");
});

test("tracker changes native template and title when switching subsystem on the same instance", () => {
  const app = new Tracker();
  for (const type of ["influence", "starship", "research", "chase", "skill", "starship", "influence"]) {
    encounter = { subsystemType: type };
    assert.equal(app._configureRenderParts({}).tracker.template,
      `modules/${moduleId}/templates/${type === "starship" ? "starship-tracker" : "tracker"}.hbs`);
    assert.equal(app.title, type === "starship" ? "Starship Encounter" : "Influence Encounter");
    const options = {};
    app._configureRenderOptions(options);
    assert.equal(options.window.title, app.title);
  }
});

test("numeric and selection prompts preserve zero, cancellation, dismissal, and form values", async () => {
  let mode;
  const DialogV2 = {
    async prompt(config) {
      assert.equal(config.rejectClose, false);
      if (mode === "dismiss") return null;
      const button = mode === "cancel" ? config.buttons[0] : config.ok;
      // Match v14's nullish callback fallback to its action identifier.
      return button.callback({}, { form: { elements: { value: { value: mode } } } }) ?? button.action;
    }
  };
  const prompts = new Function("DialogV2", "esc",
    `${between("async function promptNumber(", "let tracker;")}\nreturn { promptNumber, promptSelect };`
  )(DialogV2, String);
  for (const value of ["0", "-2", "12"]) {
    mode = value;
    assert.equal(await prompts.promptNumber("Points", 1), Number(value));
    assert.equal(await prompts.promptSelect("Select", [[value, value]]), value);
  }
  for (mode of ["cancel", "dismiss"]) {
    assert.equal(await prompts.promptNumber("Points", 1), null);
    assert.equal(await prompts.promptSelect("Select", [["id", "Label"]]), null);
  }
});

test("dirty editor protects cancel and dismiss, awaits save, and refuses to close after failed validation", async () => {
  let choice;
  const closeMethod = between("  async close(options = {})", "\n}\n\nasync function requestStarshipRole");
  const Editor = new Function("ApplicationV2", "DialogV2", "esc", "foundry",
    `return class extends ApplicationV2 { ${closeMethod} };`
  )(ApplicationV2, { wait: async () => choice }, String, {
    applications: { ux: { FormDataExtended: class { constructor() { this.object = { name: "Changed" }; } } } }
  });
  for (choice of [null, "cancel", "discard", "save"]) {
    const app = new Editor();
    app._dirty = true;
    app.encounter = { name: "Original" };
    let saved = false;
    app._save = async data => { await Promise.resolve(); assert.equal(data.name, "Changed"); saved = true; };
    await app.close();
    assert.equal(!!app.closed, ["discard", "save"].includes(choice));
    assert.equal(saved, choice === "save");
  }
  choice = "save";
  const invalid = new Editor();
  invalid._dirty = true;
  invalid.encounter = { name: "Invalid" };
  invalid._save = async () => false;
  await invalid.close();
  assert.equal(invalid.closed, undefined);
});

test("Lore picker filters examples, selects examples, normalizes custom Lore, and resolves dismissal", async () => {
  let config;
  const chooseLore = new Function("DialogV2", "LORE_CATEGORIES", "esc",
    `${between("async function chooseLoreSpecialization(", "class InfluenceTracker extends")}\nreturn chooseLoreSpecialization;`
  )({ wait: options => { config = options; } }, { "Deity *": ["Abadar Lore"] }, String);
  const handlers = {};
  const example = { dataset: { loreExample: "Abadar Lore" }, addEventListener: (type, handler) => { handlers[type] = handler; } };
  let search;
  const app = { element: {
    querySelector: () => ({ addEventListener: (_type, handler) => { search = handler; } }),
    querySelectorAll: () => [example]
  }, close: () => config.close() };
  let result = chooseLore("Deity *");
  config.render({}, app);
  search({ currentTarget: { value: "pharasma" } });
  assert.equal(example.hidden, true);
  search({ currentTarget: { value: "abadar" } });
  assert.equal(example.hidden, false);
  handlers.click({ currentTarget: example });
  assert.equal(await result, "Abadar Lore");
  for (const [input, expected] of [[" River ", "River Lore"], ["River Lore", "River Lore"], ["", null]]) {
    result = chooseLore("Deity *");
    config.buttons[0].callback({}, { form: { elements: { customLore: { value: input } } } });
    config.close();
    assert.equal(await result, expected);
  }
  result = chooseLore("Deity *");
  config.close();
  assert.equal(await result, null);
});

test("typed DC adjustments use PF2e stacking rules", () => {
  const resolveTypedDcAdjustment = new Function(
    `${between("function resolveTypedDcAdjustment", "function applicableBoons")}\nreturn resolveTypedDcAdjustment;`
  )();
  assert.equal(resolveTypedDcAdjustment([
    { type: "circumstance", value: 2 },
    { type: "circumstance", value: 2 }
  ]), 2, "same-type circumstance bonuses do not stack");
  assert.equal(resolveTypedDcAdjustment([
    { type: "circumstance", value: 1 },
    { type: "circumstance", value: 2 },
    { type: "status", value: -1 },
    { type: "status", value: -2 },
    { type: "untyped", value: 1 }
  ]), 1, "use the largest typed bonus, worst typed penalty, and all untyped adjustments");
});

test("target dialog trusts native file-picker markup and saves the native form data", async () => {
  let config, saved;
  const content = { innerHTML: "" };
  const editNpc = new Function("DialogV2", "document", "esc", "foundry", "Store",
    `${between("async function editNpc(", "async function handleNpcDrop(")}\nreturn editNpc;`
  )(class { constructor(options) { config = options; } render() {} },
    { createElement: tag => { assert.equal(tag, "div"); return content; } }, String,
    { applications: { ux: { FormDataExtended: class { constructor(form) { this.object = form; } } } } },
    { save: async record => { saved = record; } });
  const npc = { name: "Original", nickname: "", image: "original.webp" };
  const record = { npcs: [npc] };
  await editNpc(record, npc);
  assert.equal(config.content, content, "pass a trusted DOM div so v14 preserves the custom control");
  assert.match(content.innerHTML, /<file-picker name="image"/);
  assert.equal(config.buttons[1].callback, undefined, "Cancel has no persistence side effect");
  await config.buttons[0].callback({}, { form: { name: " Changed ", nickname: " Test ", image: "custom.webp", background: " Notes " } });
  assert.equal(saved, record);
  assert.deepEqual(npc, { name: "Changed", nickname: "Test", image: "custom.webp", background: "Notes", appearance: "", personality: "" });
});
