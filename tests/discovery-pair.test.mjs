import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../scripts/influence-encounters.js", import.meta.url), "utf8");
const between = (a, b) => source.slice(source.indexOf(a), source.indexOf(b));
const logic = between("function discoveryResultText(", "function usableInfluenceSkills(")
  + between("function discoveryChoiceOptions(", "async function resumePendingDiscoveries(");
function setup() {
  const encounter = {
    npcs: [{ id: "other" }, { id: "v", name: "Valerie", discovery: [{ label: "Warfare Lore", secret: true }],
      influence: [{ label: "Society", slug: "society", dc: 17 }] }],
    pendingDiscoveries: [{ id: "p", userId: "player", actorId: "pc", npcId: "v", choices: 2, logEntryId: "log" }],
    checkLog: [{ id: "log", details: [] }], discoveries: {}
  };
  const messages = [];
  const deps = {
    game: { user: { id: "gm", isGM: true }, actors: { get: () => ({ id: "pc" }) }, socket: { emit() {} } },
    Store: { get: () => encounter, save() {} }, targetDisplayName: npc => npc.name,
    trainedSkillChoicesWithPerception: () => [{slug:"society", label:"Society"}, {slug:"arcana", label:"Arcana"}],
    bestInfluenceSkillsForActor: () => [], bestPartyLoreSkills: () => [],
    ChatMessage: { create: msg => messages.push(msg), getWhisperRecipients: () => [] },
    MODULE_ID: "test", SOCKET: "test", tracker: null, esc: String,
    DialogV2: { wait: () => [{choice:"skill",named:"society"}, {choice:"skill",named:"arcana"}] }
  };
  const api = new Function(...Object.keys(deps), logic + ";return {collectDiscoveryChoices,resolveDiscovery,discoveryResultText}")( ...Object.values(deps));
  return { encounter, messages, ...api };
}

test("GM resolves both skill questions for the original player and target together", async () => {
  const { encounter, messages, collectDiscoveryChoices, resolveDiscovery } = setup();
  const pair = await collectDiscoveryChoices(2, "pc", { encounterId:"e", userId:"player", logEntryId:"log" });
  await resolveDiscovery("e", "player", pair, "log");
  const facts = encounter.discoveries.player.npcs.v.facts;
  assert.equal(facts.length, 2);
  assert.match(facts[0], /Society can influence Valerie/);
  assert.match(facts[1], /Arcana is not among/);
  assert.deepEqual(encounter.checkLog[0].details, facts);
  assert.equal(messages.length, 2);
  assert.equal(encounter.pendingDiscoveries.length, 0);
});

test("reject incomplete, duplicate, excess and invalid selections before any reveal", async () => {
  const { encounter, messages, resolveDiscovery } = setup();
  const secret = { choice:"secret", named:"" };
  for (const pair of [[], [secret], [secret, secret], [secret,{choice:"low"},{choice:"high"}], [secret,{choice:"skill",named:"unknown"}]]) {
    await resolveDiscovery("e", "player", pair, "log");
  }
  assert.equal(messages.length, 0);
  assert.equal(encounter.pendingDiscoveries.length, 1);
  assert.deepEqual(encounter.checkLog[0].details, []);
});

test("public result explains the number of choices and handles exhausted options", () => {
  const { discoveryResultText } = setup();
  assert.equal(discoveryResultText(2,1), "Success reveals one piece of information about this NPC. Use the pop-up to choose which information to reveal.");
  assert.equal(discoveryResultText(3,2), "Critical Success reveals two pieces of information about this NPC. Use the pop-up to choose the two pieces of information to reveal.");
  assert.match(discoveryResultText(3,1), /Only one/);
  assert.doesNotMatch(discoveryResultText(3,0), /pop-up/);
});
