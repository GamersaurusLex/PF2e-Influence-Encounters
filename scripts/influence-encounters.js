const MODULE_ID = "influence-encounters";
const SOCKET = `module.${MODULE_ID}`;
const REMOTE_HIGHLIGHT_MODULE_ID = "remote-highlight-ui";
const REMOTE_HIGHLIGHT_SOCKET = `module.${REMOTE_HIGHLIGHT_MODULE_ID}`;
const INFLUENCE_SCENE_CONTROL_SELECTOR = '#scene-controls-tools [data-tool="influence-encounter"]';
const SETTINGS = {
  encounters: "encounters",
  active: "activeEncounter",
  folders: "encounterFolders",
  storageVersion: "storageVersion",
  selections: "userSelections",
  highlightOnActivation: "highlightOnActivation",
  showProgressClocks: "showProgressClocks",
  manualMode: "manualMode",
  manualModeAll: "manualModeAll",
  manualModeResearch: "manualModeResearch",
  manualModeChase: "manualModeChase",
  manualModeSkill: "manualModeSkill",
  manualModeInfiltration: "manualModeInfiltration",
  manualModeStarship: "manualModeStarship"
};
const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;

const deepClone = (value) => foundry.utils.deepClone(value);
const randomID = () => foundry.utils.randomID();
const esc = (value = "") => foundry.utils.escapeHTML(String(value));
const signed = (n) => `${n >= 0 ? "+" : ""}${n}`;
const PLAYER_ROLL_STATES = new Set(["awaiting-player-roll", "awaiting-final-result"]);
const DEFAULT_ENCOUNTER_ICON = "my-icons/lex-generic-encounter-icon.webp";
const DEFAULT_CINEMATIC_IMAGE = "my-assets/lex-generic-encounter-cinematic.webp";
const DEFAULT_CHALLENGE_IMAGE = "my-assets/lex-generic-challenge.webp";

const MANUAL_MODE_SETTING_BY_TYPE = {
  influence: SETTINGS.manualMode,
  research: SETTINGS.manualModeResearch,
  chase: SETTINGS.manualModeChase,
  skill: SETTINGS.manualModeSkill,
  infiltration: SETTINGS.manualModeInfiltration,
  starship: SETTINGS.manualModeStarship
};

function manualEncounterMode(encounter) {
  const setting = MANUAL_MODE_SETTING_BY_TYPE[encounter?.subsystemType];
  return !!setting && (game.settings.get(MODULE_ID, SETTINGS.manualModeAll) || game.settings.get(MODULE_ID, setting));
}

function freeChoiceChase(encounter) {
  return encounter?.subsystemType === "chase" && encounter.chaseType === "beat-clock" && encounter.chaseObstacleOrder === "any";
}

function chaseObstacleComplete(npc) {
  return !!npc && (npc.availability === "exhausted" || (Number(npc.maximumPoints) > 0 && Number(npc.points) >= Number(npc.maximumPoints)));
}

function chaseObstacleAvailable(encounter, npc) {
  return !!npc && npc.availability !== "hidden" && !chaseObstacleComplete(npc)
    && !encounter.chaseOutcome && (freeChoiceChase(encounter) || npc.id === encounter.activeNpcId);
}

function chaseObstacleVisible(encounter, npc, isGM = game.user.isGM) {
  return !!npc && npc.availability !== "hidden" && (isGM || !encounter.obscureFutureObstacles || chaseObstacleComplete(npc)
    || encounter.npcs.indexOf(npc) <= encounter.npcs.findIndex((entry) => entry.id === encounter.activeNpcId));
}

function advanceCompletedChaseObstacle(encounter, npc) {
  npc.availability = "exhausted";
  const index = encounter.npcs.indexOf(npc);
  const next = freeChoiceChase(encounter)
    ? encounter.npcs.find((entry) => !chaseObstacleComplete(entry) && entry.availability !== "hidden")
    : encounter.npcs[index + 1];
  if (!freeChoiceChase(encounter) || encounter.activeNpcId === npc.id) {
    if (next) encounter.activeNpcId = next.id;
  }
  const won = freeChoiceChase(encounter)
    ? encounter.npcs.every(chaseObstacleComplete)
    : !next || (encounter.chaseType !== "beat-clock" && index + 1 >= encounter.opponentPosition);
  if (won) encounter.chaseOutcome = "victory";
  return { next, won };
}

function orderedSkillEncounter(encounter) {
  return encounter?.subsystemType === "skill" && !!encounter.orderedChallenges;
}

function skillChallengeProgress(challenge) {
  challenge.skillProgress ??= { successes: {}, failures: {} };
  challenge.skillProgress.successes ??= {};
  challenge.skillProgress.failures ??= {};
  return challenge.skillProgress;
}

function skillChallengeCompletionMode(challenge) {
  return challenge?.completionMode === "designated-success" ? "designated-success" : "all-success";
}

function skillChallengeActorSucceeded(challenge, actorId) {
  return !!skillChallengeProgress(challenge).successes?.[actorId];
}

function skillChallengeFailureCount(challenge, actorId = "") {
  const failures = skillChallengeProgress(challenge).failures ?? {};
  return actorId ? Math.max(0, Number(failures[actorId]) || 0) : Object.values(failures).reduce((total, count) => total + Math.max(0, Number(count) || 0), 0);
}

function skillChallengeReady(encounter, challenge) {
  if (!challenge) return false;
  if (skillChallengeCompletionMode(challenge) === "designated-success") {
    return !!challenge.designatedActorId && skillChallengeActorSucceeded(challenge, challenge.designatedActorId);
  }
  const participants = encounterParticipants(encounter);
  return participants.length > 0 && participants.every((actor) => skillChallengeActorSucceeded(challenge, actor.id));
}

function skillChallengeCanAct(encounter, challenge, actorId) {
  if (!orderedSkillEncounter(encounter) || !challenge || challenge.id !== encounter.activeNpcId || challenge.completed) return false;
  if (skillChallengeCompletionMode(challenge) === "designated-success") return challenge.designatedActorId === actorId && !skillChallengeActorSucceeded(challenge, actorId);
  return !skillChallengeActorSucceeded(challenge, actorId);
}

function recordOrderedSkillOutcome(encounter, challenge, actorId, degree) {
  const progress = skillChallengeProgress(challenge);
  if (degree >= 2) progress.successes[actorId] = true;
  else progress.failures[actorId] = Math.max(0, Number(progress.failures[actorId]) || 0) + 1;
  return { succeeded: degree >= 2, failures: Math.max(0, Number(progress.failures[actorId]) || 0), ready: skillChallengeReady(encounter, challenge) };
}

function orderedSkillChallengeStatus(encounter, challenge) {
  if (!challenge) return "No current challenge.";
  if (skillChallengeCompletionMode(challenge) === "designated-success") {
    if (!challenge.designatedActorId) return "Choose the PC who will take this challenge.";
    const actor = game.actors.get(challenge.designatedActorId);
    const actorName = actor ? participantDisplayName(encounter, actor) : "The designated PC";
    return skillChallengeActorSucceeded(challenge, challenge.designatedActorId)
      ? `${actorName} succeeded. Ready to reveal the next challenge.`
      : `${actorName} is the designated PC · ${skillChallengeFailureCount(challenge, challenge.designatedActorId)} failure${skillChallengeFailureCount(challenge, challenge.designatedActorId) === 1 ? "" : "s"}.`;
  }
  const participants = encounterParticipants(encounter);
  const successful = participants.filter((actor) => skillChallengeActorSucceeded(challenge, actor.id));
  const remaining = participants.filter((actor) => !skillChallengeActorSucceeded(challenge, actor.id));
  return remaining.length ? `${successful.length}/${participants.length} PCs succeeded — waiting on ${remaining.map((actor) => participantDisplayName(encounter, actor)).join(", ")}.` : "Every participating PC succeeded. Ready to reveal the next challenge.";
}

function defaultInfiltrationData() {
  return {
    awareness: {
      points: 0,
      maximum: 20,
      endRoundIncrease: 1,
      thresholds: [],
      clock: { enabled: false, clockId: "" }
    },
    edgePoints: { party: 0, byActor: {} },
    hideFutureObstacles: true,
    objectives: [{ id: randomID(), name: "Entry", description: "", image: DEFAULT_CHALLENGE_IMAGE, visibleToPlayers: false, completionMode: "all", requiredObstacleCount: 1 }],
    complications: [],
    advanceWorldTime: false,
    roundDurationMinutes: 10,
    outcome: "",
    outcomeText: ""
  };
}

function infiltrationObjective(encounter, objectiveId) {
  return encounter?.infiltration?.objectives?.find((objective) => objective.id === objectiveId) ?? encounter?.infiltration?.objectives?.[0] ?? null;
}

function infiltrationObstacles(encounter, objectiveId) {
  return (encounter?.npcs ?? []).filter((obstacle) => obstacle.infiltrationObjectiveId === objectiveId);
}

function infiltrationProgress(obstacle, actorId = "") {
  if (obstacle.infiltrationScope !== "individual") return Math.max(0, Number(obstacle.points) || 0);
  return Math.max(0, Number(obstacle.infiltrationPointsByActor?.[actorId]) || 0);
}

function infiltrationObstacleComplete(obstacle, actorId = "") {
  return infiltrationProgress(obstacle, actorId) >= Math.max(1, Number(obstacle.maximumPoints) || 1);
}

function infiltrationObjectiveComplete(encounter, objective, actorId = "") {
  const obstacles = infiltrationObstacles(encounter, objective?.id);
  if (!obstacles.length) return false;
  const completed = obstacles.filter((obstacle) => infiltrationObstacleComplete(obstacle, actorId)).length;
  return objective?.completionMode === "count"
    ? completed >= Math.max(1, Number(objective.requiredObstacleCount) || 1)
    : completed >= obstacles.length;
}

function infiltrationObstacleVisibleToPlayer(encounter, obstacle, actorId = "") {
  if (!encounter?.infiltration?.hideFutureObstacles) return true;
  return obstacle.id === encounter.activeNpcId || infiltrationObstacleComplete(obstacle, actorId);
}

function advanceInfiltrationObstacle(encounter, actorId, completedObstacleId) {
  const completed = encounter?.npcs?.find((obstacle) => obstacle.id === completedObstacleId);
  if (!completed || completed.infiltrationScope === "individual" || encounter.activeNpcId !== completedObstacleId) return;
  const next = encounter.npcs.find((obstacle) => obstacle.id !== completedObstacleId && !infiltrationObstacleComplete(obstacle, actorId));
  if (next) encounter.activeNpcId = next.id;
}

function infiltrationActorObjective(encounter, actorId) {
  const objectives = encounter?.infiltration?.objectives ?? [];
  return objectives.find((objective) => !infiltrationObjectiveComplete(encounter, objective, actorId)) ?? objectives.at(-1) ?? null;
}

const PF2E_SKILLS = [
  "Acrobatics", "Arcana", "Athletics", "Crafting", "Deception", "Diplomacy", "Intimidation",
  "Medicine", "Nature", "Occultism", "Performance", "Perception", "Religion", "Society",
  "Stealth", "Survival", "Thievery"
];

const PF2E_SAVES = ["Fortitude Save", "Reflex Save", "Will Save"];
const PF2E_SAVE_SLUGS = { "fortitude save": "fortitude", "reflex save": "reflex", "will save": "will" };
const SF2E_SKILLS = ["Computers", "Piloting"];
const STARSHIP_FALLBACK_ICONS = {
  [`modules/${MODULE_ID}/assets/starship-icons/interceptor.svg`]: "Interceptor",
  [`modules/${MODULE_ID}/assets/starship-icons/freighter.svg`]: "Freighter",
  [`modules/${MODULE_ID}/assets/starship-icons/cruiser.svg`]: "Cruiser",
  [`modules/${MODULE_ID}/assets/starship-icons/station.svg`]: "Station",
  [`modules/${MODULE_ID}/assets/starship-icons/anomaly.svg`]: "Cosmic anomaly",
  [`modules/${MODULE_ID}/assets/starship-icons/hostile.svg`]: "Hostile vessel"
};

const PF2E_LORE_SKILLS = [
  "Academia Lore", "Accounting Lore", "Architecture Lore", "Art Lore", "Astronomy Lore", "Carpentry Lore",
  "Circus Lore", "Driving Lore", "Engineering Lore", "Farming Lore", "Fishing Lore", "Fortune-Telling Lore",
  "Games Lore", "Genealogy Lore", "Gladiatorial Lore", "Guild Lore", "Heraldry Lore", "Herbalism Lore",
  "Hunting Lore", "Labor Lore", "Legal Lore", "Library Lore", "Mercantile Lore", "Milling Lore", "Mining Lore",
  "Piloting Lore", "Sailing Lore", "Scouting Lore", "Scribing Lore", "Stabling Lore", "Tanning Lore",
  "Theater Lore", "Underworld Lore", "Warfare Lore"
];

const LORE_CATEGORIES = {
  "Lore about a specific deity *": ["Abadar Lore", "Iomedae Lore", "Pharasma Lore", "Sarenrae Lore", "Shelyn Lore"],
  "Lore about a specific creature or narrow category of creatures *": ["Demon Lore", "Dragon Lore", "Giant Lore", "Undead Lore", "Vampire Lore"],
  "Lore about a specific public organization *": ["Hellknights Lore", "Pathfinder Society Lore", "Aspis Consortium Lore"],
  "Lore about a specific settlement *": ["Absalom Lore", "Korvosa Lore", "Magnimar Lore", "Sandpoint Lore"],
  "Lore about a specific terrain *": ["Desert Lore", "Forest Lore", "Mountain Lore", "River Lore", "Swamp Lore"],
  "Lore about a type of food or drink *": ["Alcohol Lore", "Baking Lore", "Butchering Lore", "Cooking Lore", "Tea Lore"]
};

const LEVEL_BASED_DCS = [14, 15, 16, 18, 19, 20, 22, 23, 24, 26, 27, 28, 30, 31, 32, 34, 35, 36, 38, 39, 40, 42, 44, 46, 48, 50];

function levelBasedDC(level) {
  return LEVEL_BASED_DCS[Math.max(0, Math.min(25, Number(level) || 0))];
}

function automaticSkillDC(encounter, skill = {}) {
  return Math.max(0, levelBasedDC(encounter?.level) - (isLoreSkill(skill) ? 2 : 0));
}

function skillSlug(label = "") {
  const normalized = String(label).trim().toLowerCase();
  if (PF2E_SAVE_SLUGS[normalized]) return PF2E_SAVE_SLUGS[normalized];
  const standard = PF2E_SKILLS.find((skill) => skill.toLowerCase() === normalized);
  if (standard) return standard.toLowerCase();
  return String(label).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function parsedSkill(label, dc, type) {
  const cleanLabel = String(label).replace(/\([^)]*\)/g, "").replace(/^\s*[,;:]\s*/, "").trim();
  return { id: randomID(), label: cleanLabel, slug: skillSlug(cleanLabel), description: "", dc: Number(dc), dcModified: true, lore: /\blore$/i.test(cleanLabel), secret: false };
}

function starshipActivity(id, label, skills, dc, description, options = {}) {
  const { allowLore = false, ...extra } = options;
  return { id, label, skills, dc, description, allowLore, ...extra };
}

function starshipShipKey(starship, side) {
  const fallback = side === "friendly" ? "primorata" : "heart";
  const configured = starship?.[`${side}ShipId`];
  return starship?.ships?.[configured] ? configured : fallback;
}

function starshipShip(starship, side) {
  return starship?.ships?.[starshipShipKey(starship, side)] ?? null;
}

function starshipTargetShip(starship, target) {
  if (["friendly", "primorata", "ally"].includes(target)) return starshipShip(starship, "friendly");
  if (["hostile", "heart", "enemy"].includes(target) || !target) return starshipShip(starship, "hostile");
  return starship?.ships?.[target] ?? starshipShip(starship, "hostile");
}

const STARSHIP_GUNNER_ACTIONS = [
  starshipActivity("plasma-battery", "Plasma Salvo", ["simple-ranged"], 21, "On a hit, deal 2d8+8 fire damage. The dependable damage option.", { difficulty: "Easy", damage: "2d8+8", damageType: "fire", target: "heart" }),
  starshipActivity("shieldbreaker", "Shieldbreaker Missile", ["simple-ranged"], 23, "On a hit, deal 2d6+6 electricity damage, ignoring the Heart’s current shields. On a critical hit, also prevent its next shield restoration.", { difficulty: "Average", damage: "2d6+6", damageType: "electricity", target: "heart", ignoresShields: true }),
  starshipActivity("suppress", "Suppress Emitter", ["simple-ranged"], 23, "On a hit, deal 2d6+6 fire damage and reduce the next Heart pulse’s damage to the Primorata by 8 after the save. A critical hit increases that reduction to 16.", { difficulty: "Average", damage: "2d6+6", damageType: "fire", target: "heart" }),
  starshipActivity("called-core", "Called Core Shot", ["simple-ranged"], 27, "On a hit, deal 2d10+10 fire damage, ignoring the Heart’s current shields.", { difficulty: "Hard", damage: "2d10+10", damageType: "fire", target: "heart", ignoresShields: true })
];

function defaultStarshipData() {
  return {
    stage: "role-selection",
    gunnerProfileVersion: 2,
    roleSelections: {},
    actionSelections: {},
    countdown: { enabled: true, label: "Countdown", mode: "countup", value: 0, limit: 7 },
    victoryMode: "calculated",
    outcome: "",
    friendlyShipId: "primorata",
    hostileShipId: "heart",
    ships: {
      primorata: { actorId: "", name: "Primorata", image: `modules/${MODULE_ID}/assets/starship-icons/interceptor.svg`, playerStats: "explicit", hp: 95, maxHp: 95, shields: 9, maxShields: 9, shieldRegen: 9, shieldRefreshMode: "add", ac: 24, fortitude: 14, reflex: 17 },
      heart: { actorId: "", name: "The Heart", image: `modules/${MODULE_ID}/assets/starship-icons/anomaly.svg`, playerStats: "vague", hp: 85, maxHp: 85, shields: 5, maxShields: 5, shieldRegen: 5, shieldRefreshMode: "add", ac: 21, fortitude: 0, reflex: 0, fireWeakness: 5 }
    },
    modifiers: [
      { id: "attack-run", label: "Attack Run", value: 1, type: "circumstance", description: "Pilot-created opening; set the final value for its degree of success." },
      { id: "boost-systems", label: "Boost Systems", value: 2, type: "circumstance", description: "Engineer boost to Piloting or Computers." },
      { id: "stabilize-geometry", label: "Stabilize Geometry", value: 2, type: "circumstance", description: "Magic Officer bonus to Plot Exit." },
      { id: "captain-coordination", label: "Captain Coordination", value: 1, type: "circumstance", description: "Captain-provided crew bonus." },
      { id: "planar-ward", label: "Planar Ward", value: 2, type: "status", description: "Magic Officer bonus to the next pulse save." }
    ],
    roles: [
      { id: "captain", label: "Captain", capacity: 1, activities: [
        starshipActivity("rally", "Rally", ["diplomacy", "intimidation"], 22, "Bolster the crew."),
        starshipActivity("execute-contingency", "Execute Contingency", ["diplomacy", "intimidation"], 22, "Set up a decisive reroll."),
        starshipActivity("coordinate-wing-strike", "Coordinate Wing Strike", ["diplomacy", "intimidation"], 22, "Coordinate the ship's supporting fire."),
        starshipActivity("direct-damage-control", "Direct Damage Control", ["diplomacy", "intimidation"], 22, "Direct emergency repairs.")
      ] },
      { id: "pilot", label: "Pilot", capacity: 1, activities: [
        starshipActivity("attack-run", "Attack Run", ["piloting"], 22, "Create an opening for the gunners."),
        starshipActivity("evasive-spiral", "Evasive Spiral", ["piloting"], 22, "Put the ship in a defensive position."),
        starshipActivity("skim", "Skim", ["piloting"], 24, "Ride the fracture current."),
        starshipActivity("plot-exit", "Plot Exit", ["piloting"], 22, "Bank an Escape Point.")
      ] },
      { id: "engineer", label: "Engineer", capacity: 1, activities: [
        starshipActivity("damage-control", "Damage Control", ["crafting", "athletics"], 22, "Repair hull or reinforce shields."),
        starshipActivity("overcharge", "Overcharge", ["crafting"], 22, "Overcharge the next ship strike."),
        starshipActivity("boost-systems", "Boost Systems", ["crafting"], 22, "Improve the pilot or science officer's next check.")
      ] },
      { id: "gunner", label: "Gunner", capacity: 2, activities: [
        ...deepClone(STARSHIP_GUNNER_ACTIONS)
      ] },
      { id: "science", label: "Science Officer", capacity: 1, activities: [
        starshipActivity("analyze-fracture", "Analyze Fracture", ["computers", "crafting"], 22, "Analyze the Heart's defenses.", { allowLore: true }),
        starshipActivity("disrupt-shield-cycling", "Disrupt Shield Cycling", ["computers", "crafting"], 22, "Disrupt the shield refresh.", { allowLore: true }),
        starshipActivity("interrupt-overwrite", "Interrupt Overwrite", ["computers", "crafting"], 22, "Hold back the countdown.", { allowLore: true }),
        starshipActivity("locate-tope", "Locate Tope", ["computers", "crafting"], 22, "Trace Tope through the anomaly.", { allowLore: true })
      ] },
      { id: "magic", label: "Magic Officer", capacity: 1, activities: [
        starshipActivity("planar-ward", "Planar Ward", ["arcana", "nature", "occultism", "religion"], 22, "Ward the crew against the pulse."),
        starshipActivity("turn-current", "Turn Current", ["arcana", "nature", "occultism", "religion"], 24, "Turn the fracture current against the Heart."),
        starshipActivity("phase-shot", "Phase Shot", ["arcana", "nature", "occultism", "religion"], 22, "Prepare a shield-piercing strike."),
        starshipActivity("stabilize-geometry", "Stabilize Geometry", ["arcana", "nature", "occultism", "religion"], 22, "Stabilize the escape route.")
      ] }
    ]
  };
}

function migrateStarshipGunnerActions(starship, force = false) {
  if (!force && Number(starship.gunnerProfileVersion) >= 2) return;
  const gunner = starship.roles.find((role) => role.id === "gunner");
  if (!gunner) return;
  const replacements = new Map(STARSHIP_GUNNER_ACTIONS.map((activity) => [activity.id, activity]));
  gunner.activities = gunner.activities.map((activity) => replacements.has(activity.id)
    ? { ...activity, ...deepClone(replacements.get(activity.id)) }
    : activity);
  starship.gunnerProfileVersion = 2;
}

function starshipDifficulty(dc, level) {
  const difference = Number(dc) - levelBasedDC(level);
  return difference <= -2 ? "Easy" : difference <= 0 ? "Average" : difference <= 2 ? "Hard" : "Extremely Hard";
}

function shipHullStatus(ship) {
  const percentage = Math.max(0, Math.min(100, (Number(ship?.hp) || 0) / Math.max(1, Number(ship?.maxHp) || 1) * 100));
  if (percentage >= 100) return "Undamaged";
  if (percentage >= 75) return "Lightly Damaged";
  if (percentage >= 50) return "Damaged";
  if (percentage >= 25) return "Heavily Damaged";
  if (percentage >= 10) return "Severely Damaged";
  return "Critically Damaged";
}

function starshipRole(encounter, roleId) {
  return encounter?.starship?.roles?.find((role) => role.id === roleId) ?? null;
}

function starshipActivityFor(encounter, roleId, activityId) {
  return starshipRole(encounter, roleId)?.activities?.find((activity) => activity.id === activityId) ?? null;
}

function starshipActivityChoices(actor, activity) {
  if (!actor || !activity) return [];
  const choices = trainedSkillChoicesWithPerception(actor);
  // Starship scenes can explicitly opt into narrative Lore substitutions.
  const allowed = choices.filter((skill) => activity.skills.includes(skill.slug) || (!!activity.allowLore && skill.lore));
  if (activity.skills.includes("simple-ranged")) {
    return starshipSimpleRangedStatistic(actor)
      ? [{ slug: "simple-ranged", label: "Simple Ranged Weapons", lore: false, rank: Number(actor.system?.proficiencies?.attacks?.simple?.rank) || 0 }]
      : [];
  }
  return allowed;
}

function starshipProposalChoices(actor, activity) {
  const listed = new Set(starshipActivityChoices(actor, activity).map((skill) => skill.slug));
  return trainedSkillChoicesWithPerception(actor).filter((skill) => !listed.has(skill.slug));
}

function starshipSelectedSkill(actor, activity, selection = {}) {
  const choices = selection.proposed ? starshipProposalChoices(actor, activity) : starshipActivityChoices(actor, activity);
  return choices.find((choice) => choice.slug === selection.skillSlug) ?? null;
}

function starshipFixedAttackStatistic(actor, bonus) {
  if (!actor || !game.pf2e?.Check || !game.pf2e?.CheckModifier || !game.pf2e?.Modifier) return null;
  const modifier = new game.pf2e.Modifier({ slug: "starship-fixed-attack", label: "Ship Weapon Attack", modifier: Number(bonus) || 0, type: "untyped" });
  return {
    rank: 1,
    mod: modifier.modifier,
    async roll(options = {}) {
      const check = new game.pf2e.CheckModifier("starship-fixed-attack", { modifiers: [modifier] }, options.modifiers ?? []);
      return game.pf2e.Check.roll(check, { ...options, actor, type: "attack-roll", title: options.label ?? "Starship Gunnery" });
    }
  };
}

function starshipSimpleRangedStatistic(actor) {
  if (!actor || !game.pf2e?.Check || !game.pf2e?.CheckModifier || !game.pf2e?.Modifier) return null;
  const rank = Math.max(0, Number(actor.system?.proficiencies?.attacks?.simple?.rank) || 0);
  const level = Math.max(0, Number(actor.level ?? actor.system?.details?.level?.value) || 0);
  const dexterity = Number(actor.system?.abilities?.dex?.mod) || 0;
  const proficiency = rank ? level + (rank * 2) : 0;
  const modifiers = [
    new game.pf2e.Modifier({ slug: "starship-dexterity", label: "Dexterity", modifier: dexterity, type: "ability" }),
    new game.pf2e.Modifier({ slug: "starship-simple-proficiency", label: "Simple Weapons Proficiency", modifier: proficiency, type: "proficiency" })
  ];
  return {
    rank,
    mod: dexterity + proficiency,
    async roll(options = {}) {
      const check = new game.pf2e.CheckModifier("simple-ranged", { modifiers }, options.modifiers ?? []);
      return game.pf2e.Check.roll(check, {
        ...options,
        actor,
        type: "attack-roll",
        title: options.label ?? "Starship Gunnery"
      });
    }
  };
}

function starshipShipPortrait(ship) {
  const actor = game.actors.get(ship?.actorId);
  return actor ? participantPortrait(actor) : ship?.image || Object.keys(STARSHIP_FALLBACK_ICONS)[0];
}

function starshipShipContext(ship) {
  const playerStats = game.user.isGM ? "explicit" : ship.playerStats;
  return {
    ...ship,
    image: starshipShipPortrait(ship),
    hullStatus: shipHullStatus(ship),
    showHullStatus: playerStats !== "hidden",
    showExplicitStats: playerStats === "explicit"
  };
}

function starshipClockReached(clock = {}) {
  if (!clock.enabled) return false;
  const value = Math.max(0, Number(clock.value) || 0);
  const limit = Math.max(1, Number(clock.limit) || 1);
  return clock.mode === "countdown" ? value <= 0 : value >= limit;
}

function starshipClockDisplay(clock = {}) {
  const value = Math.max(0, Number(clock.value) || 0);
  const limit = Math.max(1, Number(clock.limit) || 1);
  return clock.mode === "points" ? String(value) : `${value} / ${limit}`;
}

function starshipCalculatedOutcome(encounter) {
  const starship = encounter?.starship;
  if (!starship || starship.victoryMode !== "calculated") return starship?.outcome || "";
  if (Number(starshipShip(starship, "hostile")?.hp) <= 0) return "victory";
  if (Number(starshipShip(starship, "friendly")?.hp) <= 0 || starshipClockReached(starship.countdown)) return "failure";
  return "";
}

function updateStarshipCalculatedOutcome(encounter) {
  if (encounter?.starship?.victoryMode !== "calculated") return encounter?.starship?.outcome || "";
  encounter.starship.outcome = starshipCalculatedOutcome(encounter);
  return encounter.starship.outcome;
}

async function announceStarshipOutcome(encounter, priorOutcome = "") {
  const outcome = encounter?.starship?.outcome || "";
  if (!outcome || outcome === priorOutcome) return;
  const hostile = starshipShip(encounter.starship, "hostile")?.name || "the enemy ship";
  const message = outcome === "victory"
    ? (encounter.victoryText || `${hostile} has been defeated.`)
    : (encounter.failureText || "The crew's objective was not achieved.");
  await ChatMessage.create({
    content: `<div class="influence-chat influence-result ${outcome === "victory" ? "influence-reward" : "influence-reward-lost"}"><strong>${outcome === "victory" ? "Starship Victory" : "Starship Defeat"}</strong><p>${esc(message)}</p></div>`,
    style: CONST.CHAT_MESSAGE_STYLES.OOC,
    flags: { [MODULE_ID]: { messageKind: "result" } }
  });
}

function pendingCheckDisplay(request, position, details = {}) {
  const status = request.status ?? "requested";
  return {
    ...request,
    ...details,
    position: position + 1,
    canAdjudicate: status === "requested",
    canReopen: status === "awaiting-final-result",
    statusLabel: status === "awaiting-player-roll"
      ? "Awaiting player roll"
      : status === "awaiting-final-result"
        ? "Player rolled — awaiting final result"
        : ""
  };
}

function playerRollChecks(encounter) {
  return (encounter?.pendingChecks ?? [])
    .filter((request) => request.requesterId === game.user.id && PLAYER_ROLL_STATES.has(request.status))
    .map((request) => ({
      id: request.id,
      actorName: participantDisplayName(encounter, game.actors.get(request.actorId)),
      npcName: request.type === "starship"
        ? (starshipShip(encounter.starship, "hostile")?.name ?? "Hostile ship")
        : targetDisplayName(encounter.npcs.find((npc) => npc.id === request.npcId)),
      skillLabel: request.approval?.skill?.label ?? request.skillLabel ?? "Selected check",
      activityLabel: request.type === "starship"
        ? (starshipActivityFor(encounter, request.roleId, request.activityId)?.label ?? "Crew action")
        : "",
      canRoll: request.status === "awaiting-player-roll",
      canSubmit: request.status === "awaiting-final-result"
    }));
}

function starshipTrackerContext(encounter) {
  const manualMode = manualEncounterMode(encounter);
  const participants = encounterParticipants(encounter);
  const selection = encounterViewSelection(encounter);
  const selectedActor = participants.find((actor) => actor.id === selection.actorId) ?? null;
  const controlledActors = participants
    .filter((actor) => game.user.isGM || canUserControlActor(actor))
    .map((actor) => ({ id: actor.id, name: participantDisplayName(encounter, actor), image: participantPortrait(actor), selected: actor.id === selectedActor?.id, acted: !!encounter.actorsActed?.[actor.id] }));
  const starship = encounter.starship;
  const roleEntries = starship.roles.map((role) => {
    const assignments = participants.filter((actor) => starship.roleSelections[actor.id] === role.id)
      .map((actor) => ({ id: actor.id, name: participantDisplayName(encounter, actor), image: participantPortrait(actor) }));
    const selected = starship.roleSelections[selectedActor?.id] === role.id;
    const full = assignments.length >= Number(role.capacity);
    return {
      ...role,
      assignments,
      openSeats: Math.max(0, Number(role.capacity) - assignments.length),
      selected,
      claimDisabled: !selected && full,
      showClaim: !!selectedActor && !selected && !full,
      showUnclaim: !!selectedActor && selected,
      claimed: !!selectedActor && !selected && full
    };
  });
  const selectedRoleId = starship.roleSelections[selectedActor?.id] ?? "";
  const selectedRole = starshipRole(encounter, selectedRoleId);
  const sharedAction = starship.actionSelections[selectedActor?.id] ?? {};
  // A player chooses an activity locally first, then the GM persists it over
  // the socket. Keeping this tiny bit of client state makes the action card
  // expand immediately instead of looking like its button did nothing.
  const localAction = !game.user.isGM && selection.starshipRound === Number(encounter.currentRound)
    ? { activityId: selection.starshipActionId, skillSlug: selection.starshipSkillSlug }
    : {};
  const selectedActionId = localAction.activityId || sharedAction.activityId || "";
  const selectedSkillSlug = localAction.activityId ? localAction.skillSlug : sharedAction.skillSlug ?? "";
  const selectedSkillIsProposed = localAction.activityId ? !!localAction.starshipProposed : !!sharedAction.proposed;
  const activities = (selectedRole?.activities ?? []).map((activity) => ({
    ...activity,
    selected: activity.id === selectedActionId,
    difficulty: activity.difficulty ?? starshipDifficulty(activity.dc, encounter.level),
    choices: starshipActivityChoices(selectedActor, activity).map((skill) => ({ ...skill, selected: !selectedSkillIsProposed && skill.slug === selectedSkillSlug })),
    proposalChoices: starshipProposalChoices(selectedActor, activity).map((skill) => ({ ...skill, selected: selectedSkillIsProposed && skill.slug === selectedSkillSlug }))
  }));
  const roleSelectionComplete = participants.length > 0 && participants.every((actor) =>
    starship.roles.some((role) => starship.roleSelections[actor.id] === role.id)
  );
  const starshipOutcome = starshipCalculatedOutcome(encounter);
  const clock = { ...starship.countdown, display: starshipClockDisplay(starship.countdown) };
  const friendlyShip = starshipShip(starship, "friendly");
  const hostileShip = starshipShip(starship, "hostile");
  const finished = !!starshipOutcome;
  const tableRequest = !game.user.isGM ? encounter.pendingChecks?.[0] : null;
  const tableSpotlight = tableRequest ? {
    actorName: participantDisplayName(encounter, game.actors.get(tableRequest.actorId)),
    npcName: hostileShip?.name ?? "Hostile ship"
  } : null;
  const pendingChecks = game.user.isGM ? (encounter.pendingChecks ?? []).map((request, index) => {
    const actor = game.actors.get(request.actorId);
    const activity = starshipActivityFor(encounter, request.roleId, request.activityId);
    return pendingCheckDisplay(request, index, {
      actorName: actor ? participantDisplayName(encounter, actor) : "Missing PC",
      npcName: hostileShip?.name ?? "Hostile ship",
      skillLabel: request.approval?.skill?.label ?? request.skillLabel ?? "Unknown statistic",
      activityLabel: activity?.label ?? "Starship action"
    });
  }) : [];
  return {
    encounter, starship: { ...starship, countdown: clock, outcome: starshipOutcome }, starshipOutcome, starshipVictory: starshipOutcome === "victory", isStarship: true, isGM: game.user.isGM, noEncounter: false, isPaused: encounter.status === "paused",
    primorata: starshipShipContext(friendlyShip),
    heart: starshipShipContext(hostileShip),
    actors: participants.map((actor) => ({ id: actor.id, name: participantDisplayName(encounter, actor), image: participantPortrait(actor), acted: !!encounter.actorsActed?.[actor.id], roleLabel: starshipRole(encounter, starship.roleSelections[actor.id])?.label ?? "Unassigned" })),
    checkLog: [...(encounter.checkLog ?? [])].reverse().map((entry) => ({ ...entry,
      typeLabel: entry.type === "starship" ? "Crew Action" : entry.type,
      displayOutcome: entry.outcome,
      canCorrectOutcome: game.user.isGM && entry.correctionSnapshotId === [...(encounter.history ?? [])].findLast(isCheckSnapshot)?.id
    })),
    controlledActors, selectedActor, showParticipantSelector: game.user.isGM ? !!controlledActors.length : controlledActors.length > 1, roleEntries, activities, selectedRole, selectedActionId, selectedSkillSlug, roleSelectionComplete, pendingChecks, playerRollChecks: manualMode ? [] : playerRollChecks(encounter), tableSpotlight, finished, manualMode, roleSelectionStage: starship.stage === "role-selection", actionStage: starship.stage === "actions",
    canClaimRole: encounter.status === "active" && starship.stage === "role-selection" && !!selectedActor,
    canStartStarshipRound: game.user.isGM && encounter.status === "active" && starship.stage === "role-selection" && !finished,
    canTakeStarshipAction: encounter.status === "active" && starship.stage === "actions" && !!selectedActor && !!selectedRole && !!selectedActionId && !!selectedSkillSlug && !encounter.actorsActed?.[selectedActor.id] && !finished,
    starshipActionButtonLabel: manualMode ? "Mark Action Resolved" : "Take My Selected Action",
    canNextStarshipRound: game.user.isGM && encounter.status === "active" && starship.stage === "actions" && !encounter.pendingChecks?.length && !finished,
    canPause: game.user.isGM && encounter.status === "active", canResume: game.user.isGM && encounter.status === "paused", canOpenForPlayers: game.user.isGM && encounter.status === "active",
    canEndEncounter: game.user.isGM && encounter.status === "active" && !!starshipOutcome,
    hasStarshipClock: clock.enabled,
    canDeclareStarshipOutcome: game.user.isGM && encounter.status === "active" && starship.victoryMode === "gm" && !starshipOutcome
  };
}

function parseDcSkills(text, type) {
  const results = [];
  const matches = [...String(text).matchAll(/\bDC\s*(\d+)\s*[,;:]?\s*/gi)];
  matches.forEach((match, index) => {
    const value = text.slice(match.index + match[0].length, matches[index + 1]?.index ?? text.length)
      .replace(/[.;]+\s*$/, "").trim();
    value.replace(/\([^)]*\)/g, "").split(/\s+or\s+|\s*[,;]\s*/i).map((label) => label.trim()).filter(Boolean)
      .forEach((label) => results.push(parsedSkill(label, match[1], type)));
  });
  return results;
}

function sectionText(text, startPattern, endPattern) {
  const start = startPattern.exec(text);
  if (!start) return null;
  const remainder = text.slice(start.index + start[0].length);
  const end = endPattern.exec(remainder);
  return remainder.slice(0, end?.index ?? remainder.length).replace(/\s+/g, " ").trim();
}

function narrativeReward(description, npcId, index) {
  return { id: randomID(), kind: "narrative", label: index ? `Reward ${index + 1}` : "Reward", description, value: 0,
    type: "circumstance", mode: "narrative", scope: "both", skills: [], uses: 0, remaining: 0,
    activation: "automatic", active: true, applied: false, targetNpcId: npcId, playerVisible: true };
}

function parseInfluenceSource(source, npc) {
  const text = String(source).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  const found = [];
  const sectionEnd = /\b(?:Background|Appearance|Personality|Discovery(?:\s+Skills?)?|Influence\s+Skills?|Influence\s+DC|Influence\s+\d+|Resistances?|Strengths?|Weaknesses?)\b/i;
  for (const [key, label] of [["background", "Background"], ["appearance", "Appearance"], ["personality", "Personality"]]) {
    const value = sectionText(text, new RegExp(`\\b${label}\\s*`, "i"), sectionEnd);
    if (value === null) continue;
    npc[key] = value;
    found.push(label);
  }
  const discoveryText = sectionText(text, /\bDiscovery(?:\s+Skills?)?\s*/i, sectionEnd);
  const influenceText = sectionText(text, /\bInfluence(?:\s+Skills?)?\s*/i, /\b(?:Background|Appearance|Personality|Influence\s+\d+|Discovery(?:\s+Skills?)?|Resistances?|Strengths?|Weaknesses?)\b/i);
  if (discoveryText !== null) { npc.discovery = parseDcSkills(discoveryText, "discovery"); found.push(`${npc.discovery.length} Discovery skill(s)`); }
  if (influenceText !== null) { npc.influence = parseDcSkills(influenceText, "influence"); found.push(`${npc.influence.length} Influence skill(s)`); }

  const thresholds = [...text.matchAll(/\bInfluence\s+(\d+)\s*/gi)].filter((match) => !/\b(?:DC|Skills?)\s*$/i.test(text.slice(Math.max(0, match.index - 12), match.index)));
  if (thresholds.length) {
    npc.thresholds = thresholds.map((match, index) => {
      const raw = text.slice(match.index + match[0].length, thresholds[index + 1]?.index ?? text.length)
        .split(/\b(?:Background|Appearance|Personality|Resistances?|Strengths?|Weaknesses?)\b/i)[0].trim();
      const sentences = raw.match(/[^.!?]+[.!?]+|[^.!?]+$/g)?.map((sentence) => sentence.trim()).filter(Boolean) ?? [];
      const narrative = sentences.shift() ?? "";
      return { id: randomID(), points: Number(match[1]), label: `Influence ${match[1]}`, text: narrative,
        boons: sentences.map((sentence, rewardIndex) => narrativeReward(sentence, npc.id, rewardIndex)) };
    });
    found.push(`${npc.thresholds.length} threshold(s)`);
  }

  for (const [key, label, pattern] of [["strength", "Resistance", /\b(?:Resistances?|Strengths?)\s*/i], ["weakness", "Weakness", /\bWeaknesses?\s*/i]]) {
    const description = sectionText(text, pattern, /\b(?:Background|Appearance|Personality|Discovery(?:\s+Skills?)?|Influence(?:\s+Skills?|\s+DC|\s+\d+)|Resistances?|Strengths?|Weaknesses?)\b/i);
    if (description === null) continue;
    const magnitude = Number(description.match(/\bby\s+([+-]?\d+)\b/i)?.[1] ?? 0);
    const lowers = /\b(?:decrease|decreases|decreased|lower|lowers|lowered|reduce|reduces|reduced)\b/i.test(description);
    npc[key] = { label, description, value: magnitude ? (lowers ? -magnitude : magnitude) : 0,
      type: "circumstance", mode: magnitude ? "dc" : "narrative" };
    found.push(label);
  }
  return found;
}

function parseResearchSource(source, npc) {
  const text = String(source).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  const found = [];
  const maximumLabel = String.raw`(?:Research\s+Points?|RP)`;
  const perActor = text.match(new RegExp(`\\bMaximum\\s+${maximumLabel}\\s+per\\s+(?:PC|character)\\s*[:—-]?\\s*(\\d+)`, "i"))
    ?? text.match(new RegExp(`\\bMaximum\\s+${maximumLabel}\\s*[:—-]?\\s*\\d+[^.;]*?\\b(\\d+)\\s*(?:RP\\s*)?per\\s+(?:PC|character)`, "i"));
  if (perActor) { npc.maximumPointsPerActor = Number(perActor[1]); found.push("maximum RP per PC"); }
  const max = text.match(new RegExp(`\\bMaximum\\s+${maximumLabel}\\s*[:—-]?\\s*(\\d+)`, "i"));
  if (max) { npc.maximumPoints = Number(max[1]); found.push("maximum RP"); }
  const checks = sectionText(text, /\b(?:Research\s+Checks?|Checks?)\s*/i, /\b(?:Maximum\s+(?:(?:Research\s+)?Points?|RP)|Requirements?|Description|Background)\b/i);
  if (checks !== null) { npc.influence = parseDcSkills(checks, "research"); found.push(`${npc.influence.length} Research check(s)`); }
  const requirements = sectionText(text, /\bRequirements?\s*/i, /\b(?:Maximum\s+(?:(?:Research\s+)?Points?|RP)|Research\s+Checks?|Checks?|Description|Background)\b/i);
  if (requirements !== null) { npc.requirements = requirements; found.push("requirements"); }
  const description = sectionText(text, /\b(?:Description|Background)\s*/i, /\b(?:Maximum\s+(?:(?:Research\s+)?Points?|RP)|Research\s+Checks?|Checks?|Requirements?)\b/i);
  if (description !== null) { npc.background = description; found.push("description"); }
  return found;
}

function parseSkillChallenge(source, npc) {
  const raw = String(source).replace(/\r/g, "").trim();
  const text = raw.replace(/\s+/g, " ").trim();
  const found = [];
  const firstLine = raw.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
  const heading = firstLine.match(/^(.+?)\s+(?:SKILL\s+)?(?:CHALLENGE|OBSTACLE)(?:\s+\d+)?\s*$/i);
  if (heading) {
    npc.name = chaseTitle(heading[1].trim());
    found.push("name");
  }

  const sectionEnd = /\b(?:Description|Background|Special(?:\s+Rules?)?|Requirements?|Circumstances?|Conditional\s+Bonuses?)\b/i;
  const checksText = sectionText(text, /\b(?:Skill\s+Checks?|Checks?|Overcome)\s*/i, sectionEnd);
  const checks = parseChaseChecks(checksText ?? text);
  if (checks.length) {
    npc.influence = checks;
    found.push(`${checks.length} Skill check(s)`);
  }

  const description = sectionText(text, /\b(?:Description|Background)\s*[:—-]?\s*/i,
    /\b(?:Skill\s+Checks?|Checks?|Overcome|Special(?:\s+Rules?)?|Requirements?|Circumstances?|Conditional\s+Bonuses?)\b/i);
  if (description !== null) {
    npc.background = description;
    found.push("description");
  }

  const requirements = sectionText(text, /\b(?:Special(?:\s+Rules?)?|Requirements?|Circumstances?|Conditional\s+Bonuses?)\s*[:—-]?\s*/i,
    /\b(?:Skill\s+Checks?|Checks?|Overcome|Description|Background)\b/i);
  if (requirements !== null) {
    npc.requirements = requirements;
    found.push("special rules");
  }
  return found;
}

function chaseTitle(value = "") {
  return String(value).toLowerCase().replace(/(^|[\s—-])([a-z])/g, (_match, prefix, letter) => `${prefix}${letter.toUpperCase()}`);
}

function parseChaseChecks(text) {
  const results = [];
  const matches = [...String(text).replace(/\s+/g, " ").matchAll(/\bDC\s*(\d+)\s*/gi)];
  matches.forEach((match, index) => {
    const segment = text.replace(/\s+/g, " ").slice(match.index + match[0].length, matches[index + 1]?.index ?? text.length)
      .replace(/^\s*[,;:]\s*/, "").split(/\s+to\b/i)[0].replace(/[.,;:]+\s*$/, "").trim();
    segment.split(/\s+or\s+|\s*[,;]\s*/i).map((label) => label.trim()).filter(Boolean)
      .forEach((label) => results.push(parsedSkill(label, match[1], "chase")));
  });
  return results;
}

function parseChaseObstacles(source) {
  // Paizo PDF copy/paste can introduce non-printing page-layout characters
  // between a title and "OBSTACLE". Published headings also omit a level often.
  const text = String(source).replace(/\r/g, "").replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "");
  const headers = [...text.matchAll(/^\s*(?:\d+\.\s*)?([^\n]+?)\s+OBSTACLE(?:\s+(\d+))?\s*$/gim)];
  const obstacles = [];
  for (let index = 0; index < headers.length; index += 1) {
    const header = headers[index];
    const body = text.slice(header.index + header[0].length, headers[index + 1]?.index ?? text.length).trim();
    const lines = body.split("\n").map((line) => line.trim()).filter(Boolean);
    const statsIndex = lines.findIndex((line) => /\bChase\s+Points?\b/i.test(line));
    if (statsIndex < 0) continue;
    const statLines = lines.slice(statsIndex);
    let lastDcLine = -1;
    statLines.forEach((line, lineIndex) => { if (/\bDC\s*\d+/i.test(line)) lastDcLine = lineIndex; });
    const skillContinuation = new RegExp(`^(?:${[...PF2E_SKILLS, ...PF2E_SAVES].map((skill) => skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?:\\s+or\\s+.+)?\\b`, "i");
    let descriptionIndex = -1;
    for (let lineIndex = lastDcLine + 1; lineIndex < statLines.length; lineIndex += 1) {
      const line = statLines[lineIndex];
      if (/^[A-Z](?:[A-Za-z’'\-]+)?\b/.test(line) && !skillContinuation.test(line) && !/^DC\b/i.test(line)) { descriptionIndex = lineIndex; break; }
    }
    const statText = statLines.slice(0, descriptionIndex < 0 ? statLines.length : descriptionIndex).join(" ");
    const points = Number(statText.match(/\bChase\s+Points?\s*(\d+)/i)?.[1] ?? 0);
    const overcome = statText.match(/\bOvercome\s+(.+)$/i)?.[1] ?? "";
    const checks = parseChaseChecks(overcome);
    if (!points || !checks.length) continue;
    const description = descriptionIndex < 0 ? "" : statLines.slice(descriptionIndex).join(" ");
    obstacles.push(chaseObstacle(randomID(), chaseTitle(header[1].trim()), points, checks.map((skill) => [skill.slug, skill.label, skill.dc, skill.lore]), description));
  }
  return { obstacles, level: Number(headers[0]?.[2] ?? 0) };
}

function normalizeReward(boon, targetId = "") {
  boon.id ||= randomID();
  boon.kind = ["modifier", "ip", "narrative"].includes(boon.kind) ? boon.kind : (boon.mode === "narrative" ? "narrative" : "modifier");
  boon.activation = boon.activation === "manual" ? "manual" : "automatic";
  boon.active = boon.active ?? boon.activation === "automatic";
  boon.applied ??= false;
  boon.playerVisible ??= true;
  boon.targetNpcId ??= targetId;
  boon.scope ??= "both";
  boon.mode ??= boon.kind === "narrative" ? "narrative" : "roll";
  boon.skills = Array.isArray(boon.skills) ? boon.skills : String(boon.skills ?? "").split(",").map((skill) => skill.trim()).filter(Boolean);
  boon.uses = Math.max(0, Number(boon.uses ?? 999));
  boon.remaining = Math.max(0, Number(boon.remaining ?? boon.uses));
}

function indexedArray(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return [];
  return Object.entries(value)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, entry]) => entry);
}

function isGeneratedPlaceholderNpc(encounter, npc) {
  const matchesLegacyDiscovery = npc.discovery.length === encounter.discovery.length
    && npc.discovery.every((skill, index) => skill.id === encounter.discovery[index]?.id);
  return !npc.actorId
    && npc.name === encounter.name
    && npc.image === encounter.image
    && Number(npc.points) === 0
    && !npc.background && !npc.appearance && !npc.personality
    && !npc.influence.length && !npc.thresholds.length
    && !npc.weakness?.description && !npc.strength?.description
    && matchesLegacyDiscovery;
}

function migrateEvacuationDisaster(encounter, infiltration) {
  // Upgrade the original evacuation import's identical single-use Disaster cues.
  const disasterCues = infiltration.complications.filter((c) => /^Disaster! — cue \d\d$/.test(c.name) && c.trigger === "manual" && c.resolution === "narrative");
  if (disasterCues.length === 20 && new Set(disasterCues.map((c) => c.description)).size === 1 && disasterCues.every((c) => !c.runtimeObstacleId)) {
    const disaster = disasterCues[0];
    disaster.name = "Disaster!";
    disaster.trigger = "awareness";
    disaster.repeatInterval = 5;
    disaster.description = disaster.description.replace("These cue cards are GM-manual so the avalanche exception and immediate complication timing stay correct.", "Disaster triggers automatically when Awareness crosses each multiple of 5; the GM may also trigger it manually.");
    disaster.triggered = false;
    disaster.resolved = false;
    infiltration.awareness.uncapped = true;
    const redundant = new Set(disasterCues.slice(1).map((c) => c.id));
    infiltration.complications = infiltration.complications.filter((c) => !redundant.has(c.id));
    infiltration.awareness.thresholds = infiltration.awareness.thresholds.filter((t) => !/^Disaster at \d+ Awareness — GM reminder$/.test(t.label));
    const avalanche = indexedArray(encounter.npcs).find((n) => n.id === "bef5a53947ac42c5" && n.name === "Recent Avalanche");
    if (avalanche) avalanche.infiltrationCriticalFailureAwareness = 1;
  }
}

function normalizeEncounterCollections(encounter) {
  // Encounters saved before lifecycle states were introduced still retain their
  // active-id setting. Infer the missing state so their player actions and
  // sidebar lifecycle controls continue to work.
  const activeId = game.settings.get(MODULE_ID, SETTINGS.active) ?? "";
  // The world-level active encounter setting is authoritative for pre-v0.8.6
  // records. A stale lifecycle label must not leave an encounter visibly open
  // while preventing its GM controls and player actions from working.
  if (encounter.id && encounter.id === activeId && encounter.status !== "paused") encounter.status = "active";
  else if (!["draft", "active", "paused", "complete"].includes(encounter.status)) encounter.status = "draft";
  encounter.subsystemType = ["influence", "research", "chase", "skill", "infiltration", "starship"].includes(encounter.subsystemType) ? encounter.subsystemType : "influence";
  encounter.sceneCarousel = foundry.utils.mergeObject({
    mode: "cinematic", sceneId: "", defaultBackdropId: "", phaseBackdrops: {}, targetBackdrops: {},
    objectiveBackdrops: {}, complicationBackdrops: {}
  }, encounter.sceneCarousel ?? {}, { inplace: false, overwrite: true });
  encounter.sceneCarousel.mode = ["cinematic", "scene", "current"].includes(encounter.sceneCarousel.mode) ? encounter.sceneCarousel.mode : "cinematic";
  for (const key of ["phaseBackdrops", "targetBackdrops", "objectiveBackdrops", "complicationBackdrops"]) {
    if (!encounter.sceneCarousel[key] || typeof encounter.sceneCarousel[key] !== "object") encounter.sceneCarousel[key] = {};
  }
  if (encounter.subsystemType === "starship") {
    const savedShips = deepClone(encounter.starship?.ships ?? {});
    const savedGunnerActivities = indexedArray(encounter.starship?.roles).find((role) => role.id === "gunner")?.activities;
    const migrateLegacyGunnerActions = indexedArray(savedGunnerActivities).some((activity) => ["Plasma Battery", "Shieldbreaker", "Suppress", "Called Shot: Core"].includes(activity.label))
      || indexedArray(savedGunnerActivities).some((activity) => STARSHIP_GUNNER_ACTIONS.some((replacement) => replacement.id === activity.id) && !activity.difficulty);
    const defaults = defaultStarshipData();
    encounter.starship = foundry.utils.mergeObject(defaults, encounter.starship ?? {}, { inplace: false, overwrite: true });
    encounter.starship.stage = ["role-selection", "actions"].includes(encounter.starship.stage) ? encounter.starship.stage : "role-selection";
    encounter.starship.roleSelections = encounter.starship.roleSelections && typeof encounter.starship.roleSelections === "object" ? encounter.starship.roleSelections : {};
    encounter.starship.actionSelections = encounter.starship.actionSelections && typeof encounter.starship.actionSelections === "object" ? encounter.starship.actionSelections : {};
    // FormData expands indexed inputs into objects; runtime code expects arrays.
    encounter.starship.roles = indexedArray(encounter.starship.roles);
    encounter.starship.modifiers = indexedArray(encounter.starship.modifiers);
    encounter.starship.countdown.value = Math.max(0, Number(encounter.starship.countdown.value) || 0);
    encounter.starship.countdown.limit = Math.max(1, Number(encounter.starship.countdown.limit) || 7);
    encounter.starship.countdown.label = String(encounter.starship.countdown.label || "Countdown").trim() || "Countdown";
    encounter.starship.countdown.mode = ["countup", "countdown", "points"].includes(encounter.starship.countdown.mode) ? encounter.starship.countdown.mode : "countup";
    encounter.starship.countdown.enabled = encounter.starship.countdown.enabled !== false;
    encounter.starship.victoryMode = encounter.starship.victoryMode === "gm" ? "gm" : "calculated";
    encounter.starship.outcome = ["victory", "failure"].includes(encounter.starship.outcome) ? encounter.starship.outcome : "";
    encounter.starship.friendlyShipId = starshipShipKey(encounter.starship, "friendly");
    encounter.starship.hostileShipId = starshipShipKey(encounter.starship, "hostile");
    for (const [shipId, ship] of Object.entries(encounter.starship.ships)) {
      const savedShip = savedShips[shipId] ?? {};
      ship.actorId ||= "";
      ship.playerStats = ["explicit", "vague", "hidden"].includes(ship.playerStats) ? ship.playerStats : "vague";
      ship.maxHp = Math.max(1, Number(ship.maxHp) || 1);
      ship.hp = Math.max(0, Math.min(ship.maxHp, Number(ship.hp) || 0));
      // Legacy scenes used shieldRefresh as both the display maximum and a full refill.
      // Preserve that behavior only when those new fields were absent in saved data.
      const legacyRefresh = !Object.hasOwn(savedShip, "maxShields") && !Object.hasOwn(savedShip, "shieldRegen");
      ship.maxShields = Math.max(0, Number(savedShip.maxShields ?? Math.max(Number(ship.maxShields) || 0, Number(savedShip.shields) || 0, Number(ship.shieldRefresh) || 0)) || 0);
      ship.shieldRegen = Math.max(0, Number(savedShip.shieldRegen ?? ship.shieldRegen ?? ship.shieldRefresh) || 0);
      ship.shieldRefreshMode = legacyRefresh
        ? (Number(savedShip.shields) > Number(savedShip.shieldRefresh) ? "add" : "set")
        : (ship.shieldRefreshMode === "set" ? "set" : "add");
      ship.shields = Math.max(0, Math.min(ship.maxShields, Number(ship.shields) || 0));
      ship.shieldRefresh = Math.max(0, Number(ship.shieldRefresh) || 0);
    }
    for (const role of encounter.starship.roles) {
      role.capacity = Math.max(1, Number(role.capacity) || 1);
      role.activities = indexedArray(role.activities);
      for (const activity of role.activities) {
        activity.skills = Array.isArray(activity.skills) ? activity.skills : String(activity.skills ?? "").split(",").map((skill) => skillSlug(skill)).filter(Boolean);
        activity.dc = Math.max(0, Number(activity.dc) || levelBasedDC(encounter.level));
        activity.allowLore = !!activity.allowLore;
        const fixedAttack = String(activity.description ?? "").match(/\bfixed\s*\+(\d+)\b/i);
        if (!(Number(activity.attackBonus) > 0) && fixedAttack) activity.attackBonus = Number(fixedAttack[1]);
      }
    }
    migrateStarshipGunnerActions(encounter.starship, migrateLegacyGunnerActions);
  }
  encounter.chaseType = ["chase-down", "run-away", "beat-clock", "competitive", "custom"].includes(encounter.chaseType) ? encounter.chaseType : "chase-down";
  if (encounter.subsystemType === "infiltration") {
    encounter.infiltration = foundry.utils.mergeObject(defaultInfiltrationData(), encounter.infiltration ?? {}, { inplace: false, overwrite: true });
    const infiltration = encounter.infiltration;
    infiltration.awareness = foundry.utils.mergeObject(defaultInfiltrationData().awareness, infiltration.awareness ?? {}, { inplace: false, overwrite: true });
    infiltration.awareness.points = Math.max(0, Number(infiltration.awareness.points) || 0);
    infiltration.awareness.maximum = Math.max(1, Number(infiltration.awareness.maximum) || 20);
    infiltration.awareness.endRoundIncrease = Math.max(0, Number(infiltration.awareness.endRoundIncrease) || 0);
    infiltration.awareness.thresholds = indexedArray(infiltration.awareness.thresholds).map((threshold) => ({
      id: threshold.id || randomID(), points: Math.max(1, Number(threshold.points) || 1), label: String(threshold.label || "Awareness consequence"),
      description: String(threshold.description || ""), complicationId: threshold.complicationId || "", triggered: !!threshold.triggered
    })).sort((a, b) => a.points - b.points);
    infiltration.awareness.clock = foundry.utils.mergeObject({ enabled: false, clockId: "" }, infiltration.awareness.clock ?? {}, { inplace: false, overwrite: true });
    infiltration.edgePoints = foundry.utils.mergeObject({ party: 0, byActor: {} }, infiltration.edgePoints ?? {}, { inplace: false, overwrite: true });
    infiltration.edgePoints.party = Math.max(0, Number(infiltration.edgePoints.party) || 0);
    infiltration.hideFutureObstacles = infiltration.hideFutureObstacles !== false;
    infiltration.edgePoints.byActor = infiltration.edgePoints.byActor && typeof infiltration.edgePoints.byActor === "object" ? infiltration.edgePoints.byActor : {};
    for (const [actorId, points] of Object.entries(infiltration.edgePoints.byActor)) infiltration.edgePoints.byActor[actorId] = Math.max(0, Number(points) || 0);
    infiltration.objectives = indexedArray(infiltration.objectives).map((objective, index) => ({
      id: objective.id || randomID(), name: String(objective.name || `Objective ${index + 1}`), description: String(objective.description || ""), image: String(objective.image || ""),
      visibleToPlayers: !!objective.visibleToPlayers, completionMode: objective.completionMode === "count" ? "count" : "all", requiredObstacleCount: Math.max(1, Number(objective.requiredObstacleCount) || 1)
    }));
    if (!infiltration.objectives.length) infiltration.objectives.push(defaultInfiltrationData().objectives[0]);
    infiltration.complications = indexedArray(infiltration.complications).map((complication, index) => ({
      id: complication.id || randomID(), name: String(complication.name || `Complication ${index + 1}`), description: String(complication.description || ""), image: String(complication.image || ""),
      trigger: ["awareness", "criticalFailure", "manual"].includes(complication.trigger) ? complication.trigger : "manual",
      awarenessPoints: Math.max(0, Number(complication.awarenessPoints) || 0), scope: ["party", "triggering", "triggering-pc", "assign-one-pc"].includes(complication.scope) ? complication.scope : "party",
      repeatInterval: complication.resolution === "narrative" ? Math.max(0, Math.floor(Number(complication.repeatInterval) || 0)) : 0,
      resolution: complication.resolution === "narrative" ? "narrative" : "blocking", points: Math.max(1, Number(complication.points) || 1),
      checks: indexedArray(complication.checks).map((check) => ({
        id: check.id || randomID(), slug: skillSlug(check.slug || check.label), label: String(check.label || ""), description: String(check.description || ""),
        dc: Math.max(0, Number(check.dc) || automaticSkillDC(encounter, check)), dcModified: typeof check.dcModified === "boolean" ? check.dcModified : true,
        lore: !!check.lore, anyLore: !!check.anyLore
      })), triggered: !!complication.triggered, resolved: !!complication.resolved,
      runtimeObstacleId: String(complication.runtimeObstacleId || ""), assignedActorId: String(complication.assignedActorId || "")
    }));
    migrateEvacuationDisaster(encounter, infiltration);
    infiltration.advanceWorldTime = !!infiltration.advanceWorldTime;
    infiltration.roundDurationMinutes = Math.max(1, Number(infiltration.roundDurationMinutes) || 10);
    infiltration.outcome = ["success", "victory", "failure"].includes(infiltration.outcome) ? infiltration.outcome : "";
    infiltration.outcomeText = String(infiltration.outcomeText || "");
  }
  encounter.currentRound = Math.max(1, Number(encounter.currentRound) || 1);
  encounter.subjectStartPosition = Math.max(0, Math.trunc(Number(encounter.subjectStartPosition ?? encounter.opponentPosition ?? 1) || 0));
  const savedSubjectPosition = Number(encounter.opponentPosition);
  encounter.opponentPosition = Number.isFinite(savedSubjectPosition)
    ? Math.max(0, Math.trunc(savedSubjectPosition))
    : encounter.subjectStartPosition;
  encounter.opponentPace = Math.max(0, Math.trunc(Number(encounter.opponentPace ?? 1) || 0));
  encounter.subjectTurnOrder = ["before", "after"].includes(encounter.subjectTurnOrder) ? encounter.subjectTurnOrder : (encounter.chaseType === "run-away" ? "after" : "before");
  encounter.obscureFutureObstacles = !!encounter.obscureFutureObstacles;
  encounter.chaseObstacleOrder = encounter.chaseObstacleOrder === "any" ? "any" : "ordered";
  encounter.chaseDesignedPartySize = Math.max(1, Math.trunc(Number(encounter.chaseDesignedPartySize) || 4));
  if (encounter.subsystemType === "research" && encounter.promptAdvanceWhenAllActed === undefined) encounter.promptAdvanceWhenAllActed = true;
  encounter.promptAdvanceWhenAllActed = !!encounter.promptAdvanceWhenAllActed;
  encounter.roundLimit = encounter.subsystemType === "skill"
    ? Math.max(1, Number(encounter.roundLimit) || 3)
    : encounter.subsystemType === "chase" && encounter.chaseType === "beat-clock"
      ? Math.max(1, Number(encounter.roundLimit) || 3)
      : Math.max(0, Number(encounter.roundLimit) || 0);
  encounter.dcVisibility = ["exact", "relative", "hidden"].includes(encounter.dcVisibility) ? encounter.dcVisibility : "exact";
  encounter.showResearchSkills = encounter.showResearchSkills !== false;
  encounter.victoryText ??= "";
  encounter.failureText ??= "";
  encounter.victorySplashImage ??= "";
  encounter.victorySplashText ||= "You Win!";
  encounter.victorySplashMode = encounter.victorySplashMode === "manual" ? "manual" : "automatic";
  encounter.chaseOutcome = ["victory", "failure"].includes(encounter.chaseOutcome) ? encounter.chaseOutcome : "";
  encounter.skillPoints = Math.max(0, Number(encounter.skillPoints) || 0);
  encounter.skillPointGoal = Math.max(1, Number(encounter.skillPointGoal) || 8);
  encounter.skillScoringMode = encounter.skillScoringMode === "individual" ? "individual" : "shared";
  encounter.skillVictoryMode = encounter.skillVictoryMode === "gm" ? "gm" : "goal";
  encounter.skillPointsByActor = encounter.skillPointsByActor && typeof encounter.skillPointsByActor === "object" ? encounter.skillPointsByActor : {};
  for (const [actorId, points] of Object.entries(encounter.skillPointsByActor)) encounter.skillPointsByActor[actorId] = Math.max(0, Number(points) || 0);
  if (encounter.skillScoringMode === "individual") encounter.skillPoints = Object.values(encounter.skillPointsByActor).reduce((total, points) => total + points, 0);
  encounter.skillWinnerActorId ??= "";
  encounter.skillOutcome = ["victory", "failure"].includes(encounter.skillOutcome) ? encounter.skillOutcome : "";
  encounter.skillDescription ??= "";
  // This is the encounter-level briefing players can consult without exposing
  // target-only GM notes such as Background and Personality.
  encounter.playerDescription ??= "";
  encounter.chaseDescription ??= "";
  encounter.chaseSubject = foundry.utils.mergeObject({ name: "Chase Objective", nickname: "", image: DEFAULT_CHALLENGE_IMAGE, label: "Quarry", actorId: "" }, encounter.chaseSubject ?? {}, { inplace: false, overwrite: true });
  encounter.researchPoints = Math.max(0, Number(encounter.researchPoints) || 0);
  encounter.researchThresholds = indexedArray(encounter.researchThresholds);
  encounter.researchThresholds.forEach((threshold) => {
    threshold.id ||= randomID();
    threshold.points = Number(threshold.points) || 0;
    threshold.boons = indexedArray(threshold.boons);
    threshold.boons.forEach((boon) => normalizeReward(boon));
  });
  encounter.researchInterval ??= { value: 1, unit: "hour" };
  encounter.researchAdvanceWorldTime = !!encounter.researchAdvanceWorldTime;
  encounter.progressClock = foundry.utils.mergeObject({ enabled: false, clockId: "" }, encounter.progressClock ?? {}, { inplace: false, overwrite: true });
  encounter.participantNicknames = encounter.participantNicknames && typeof encounter.participantNicknames === "object" ? encounter.participantNicknames : {};
  encounter.discovery = indexedArray(encounter.discovery);
  encounter.influence = indexedArray(encounter.influence);
  encounter.thresholds = indexedArray(encounter.thresholds);
  encounter.thresholds.forEach((threshold) => threshold.boons = indexedArray(threshold.boons));
  encounter.activeEffects = indexedArray(encounter.activeEffects);
  encounter.activeEffects.forEach((effect) => {
    effect.id ||= randomID();
    effect.kind = "modifier";
    effect.label ||= "Circumstance";
    effect.description ??= "";
    effect.value = Number(effect.value) || 0;
    effect.type = ["circumstance", "status", "item", "untyped"].includes(effect.type) ? effect.type : "circumstance";
    effect.mode = effect.mode === "dc" ? "dc" : "roll";
    effect.scope = ["chase", "skill", "infiltration"].includes(encounter.subsystemType) ? encounter.subsystemType : (effect.scope ?? "both");
    effect.targetNpcId ??= "";
    effect.skills = Array.isArray(effect.skills) ? effect.skills : String(effect.skills ?? "").split(",").map((skill) => skillSlug(skill)).filter(Boolean);
    effect.uses = Math.max(1, Number(effect.uses) || 999);
    effect.remaining = Math.max(1, Number(effect.remaining) || effect.uses);
    effect.activation = "manual";
  });
  encounter.checkLog = indexedArray(encounter.checkLog);
  encounter.pendingDiscoveries = indexedArray(encounter.pendingDiscoveries);
  encounter.pendingChecks = indexedArray(encounter.pendingChecks);
  encounter.pendingChecks.forEach((request) => {
    request.status = ["requested", ...PLAYER_ROLL_STATES].includes(request.status) ? request.status : "requested";
    request.approval ??= null;
    request.playerRoll ??= null;
  });
  encounter.npcs = indexedArray(encounter.npcs);
  encounter.orderedChallenges = !!encounter.orderedChallenges;
  if (encounter.subsystemType === "skill") {
    const firstChallenge = encounter.npcs[0] ?? null;
    if (!encounter.activeNpcId || !encounter.npcs.some((challenge) => challenge.id === encounter.activeNpcId)) encounter.activeNpcId = firstChallenge?.id ?? "";
    for (const challenge of encounter.npcs) {
      challenge.completionMode = skillChallengeCompletionMode(challenge);
      challenge.designatedActorId = String(challenge.designatedActorId ?? "");
      challenge.failureConsequence = String(challenge.failureConsequence ?? "");
      challenge.completed = !!challenge.completed;
      skillChallengeProgress(challenge);
    }
  }
  // Preserve the legacy single-NPC fallback, but let new multi-NPC drafts begin
  // empty so their first target must be deliberately added or dropped.
  if (!encounter.npcs.length && encounter.encounterType !== "multiple" && encounter.subsystemType !== "starship") {
    encounter.npcs = [{ id: randomID(), name: encounter.name, image: encounter.image, actorId: "" }];
  }
  encounter.npcs.forEach((npc) => {
    npc.id ||= randomID();
    npc.name ||= ["chase", "infiltration"].includes(encounter.subsystemType) ? "New Obstacle" : encounter.subsystemType === "skill" ? "New Challenge" : "Influence Target";
    npc.image ||= DEFAULT_CHALLENGE_IMAGE;
    npc.actorId ||= "";
    npc.nickname ??= "";
    npc.progressClockId ??= "";
    npc.background ??= "";
    npc.appearance ??= "";
    npc.personality ??= "";
    // Research sources can set the scene without replacing their own portrait.
    npc.cinematicBackgroundImage ??= "";
    npc.esotericLoreRelevant = !!npc.esotericLoreRelevant;
    npc.esotericLoreMonsterHauntCurse = !!npc.esotericLoreMonsterHauntCurse;
    npc.points = Number(npc.points ?? encounter.points) || 0;
    npc.maximumPoints = Math.max(0, Number(npc.maximumPoints) || 0);
    npc.baseMaximumPoints = Math.max(0, Number(npc.baseMaximumPoints ?? npc.maximumPoints) || 0);
    npc.maximumPointsPerActor = Math.max(0, Number(npc.maximumPointsPerActor) || 0);
    npc.researchByActor = npc.researchByActor && typeof npc.researchByActor === "object" ? npc.researchByActor : {};
    for (const [actorId, rawRecord] of Object.entries(npc.researchByActor)) {
      const record = rawRecord && typeof rawRecord === "object" ? rawRecord : {};
      record.points = Math.max(0, Number(record.points) || 0);
      record.availability = ["available", "unavailable", "exhausted"].includes(record.availability) ? record.availability : "available";
      if (record.availability !== "unavailable") record.availability = npc.maximumPointsPerActor && record.points >= npc.maximumPointsPerActor ? "exhausted" : "available";
      npc.researchByActor[actorId] = record;
    }
    npc.availability = ["hidden", "available", "exhausted"].includes(npc.availability) ? npc.availability : "available";
    npc.requirements ??= "";
    npc.researchInterval ??= "";
    npc.awards = foundry.utils.mergeObject({ criticalFailure: -1, failure: 0, success: 1, criticalSuccess: 2 }, npc.awards ?? {}, { inplace: false, overwrite: true });
    if (encounter.subsystemType === "research" && npc.maximumPoints && npc.points >= npc.maximumPoints) npc.availability = "exhausted";
    if (encounter.subsystemType === "chase") {
      if (npc.maximumPoints) npc.points = Math.min(npc.maximumPoints, npc.points);
      npc.availability = npc.maximumPoints && npc.points >= npc.maximumPoints ? "exhausted" : "available";
    }
    if (encounter.subsystemType === "infiltration") {
      npc.infiltrationObjectiveId = infiltrationObjective(encounter, npc.infiltrationObjectiveId)?.id ?? encounter.infiltration.objectives[0].id;
      npc.infiltrationScope = npc.infiltrationScope === "individual" ? "individual" : "group";
      npc.infiltrationPointsByActor = npc.infiltrationPointsByActor && typeof npc.infiltrationPointsByActor === "object" ? npc.infiltrationPointsByActor : {};
      for (const [actorId, points] of Object.entries(npc.infiltrationPointsByActor)) npc.infiltrationPointsByActor[actorId] = Math.max(0, Number(points) || 0);
      npc.infiltrationNarrativeOnly = !!npc.infiltrationNarrativeOnly;
      npc.availability = npc.availability === "hidden" ? "hidden" : "available";
    }
    npc.discovery = indexedArray(npc.discovery ?? deepClone(encounter.discovery));
    npc.influence = indexedArray(npc.influence ?? deepClone(encounter.influence));
    for (const skill of [...npc.discovery, ...npc.influence]) {
      skill.dc = Number(skill.dc) || 0;
      skill.description ??= "";
      // Legacy encounters predate automatic DC tracking. Treat their values as
      // GM-authored so a future level change can never overwrite them.
      skill.dcModified = typeof skill.dcModified === "boolean" ? skill.dcModified : skill.dcModified === "false" ? false : true;
    }
    npc.discovery.forEach((skill) => skill.secret = !!skill.secret);
    // Chase Overcome checks are published, player-facing options. Unlike
    // Influence skills, they are never discoveries that need to be revealed.
    npc.influence.forEach((skill) => skill.known = encounter.subsystemType === "chase" ? true : !!skill.known);
    npc.weakness = foundry.utils.mergeObject(deepClone(encounter.weakness ?? DEFAULT_ENCOUNTER.weakness), npc.weakness ?? {}, { inplace: false, overwrite: true });
    npc.strength = foundry.utils.mergeObject(deepClone(encounter.strength ?? DEFAULT_ENCOUNTER.strength), npc.strength ?? {}, { inplace: false, overwrite: true });
    npc.weakness.mode ??= "roll";
    npc.strength.mode ??= "roll";
    npc.thresholds = indexedArray(npc.thresholds ?? deepClone(encounter.thresholds));
    npc.thresholds.forEach((threshold) => {
      threshold.id ||= randomID();
      threshold.points = Number(threshold.points) || 0;
      threshold.boons = indexedArray(threshold.boons);
      threshold.boons.forEach((boon) => normalizeReward(boon, npc.id));
    });
  });
  if (encounter.npcs.length > 1 && encounter.npcs.some((npc) => npc.actorId)) {
    encounter.npcs = encounter.npcs.filter((npc) => !isGeneratedPlaceholderNpc(encounter, npc));
  }
  if (encounter.subsystemType === "chase") {
    const lastPosition = Math.max(0, encounter.npcs.length - 1);
    encounter.subjectStartPosition = Math.min(lastPosition, encounter.subjectStartPosition);
    encounter.opponentPosition = Math.min(lastPosition, encounter.opponentPosition);
    if (encounter.status === "draft") encounter.opponentPosition = encounter.subjectStartPosition;
  }
  encounter.activeNpcId = encounter.npcs.some((npc) => npc.id === encounter.activeNpcId)
    ? encounter.activeNpcId
    : encounter.npcs[0]?.id ?? "";
  if (encounter.subsystemType === "chase") {
    let activeIndex = encounter.npcs.findIndex((npc) => npc.id === encounter.activeNpcId);
    while (activeIndex >= 0 && encounter.npcs[activeIndex]?.availability === "exhausted" && encounter.npcs[activeIndex + 1]) activeIndex += 1;
    if (activeIndex >= 0) encounter.activeNpcId = encounter.npcs[activeIndex].id;
  }
  encounter.backgroundImage ??= "";
  encounter.backgroundBlur ??= 6;
  encounter.presentationVisible ??= true;
  encounter.revealInfluenceRewardsDuringEncounter = encounter.revealInfluenceRewardsDuringEncounter !== false;
  encounter.influenceRewardsManuallyRevealed = !!encounter.influenceRewardsManuallyRevealed;
  encounter.journalId ??= "";
  encounter.endedAt ??= null;
  encounter.folderId ??= "";
  encounter.encounterType = ["research", "chase", "skill", "infiltration", "starship"].includes(encounter.subsystemType) || encounter.encounterType === "multiple" ? "multiple" : "single";
  encounter.discoveries ??= {};
  for (const record of Object.values(encounter.discoveries)) {
    record.npcs ??= {};
    if (record.facts?.length && !Object.keys(record.npcs).length && encounter.activeNpcId) {
      record.npcs[encounter.activeNpcId] = { facts: record.facts, secretSkill: record.secretSkill ?? false };
    }
  }
  return encounter;
}

const DEFAULT_ENCOUNTER = {
  id: "",
  name: "New Influence Encounter",
  encounterType: "single",
  subsystemType: "influence",
  image: DEFAULT_ENCOUNTER_ICON,
  npcs: [],
  activeNpcId: "",
  activeActorId: "",
  backgroundImage: DEFAULT_CINEMATIC_IMAGE,
  backgroundBlur: 6,
  presentationVisible: true,
  sceneCarousel: { mode: "cinematic", sceneId: "", defaultBackdropId: "", phaseBackdrops: {}, targetBackdrops: {}, objectiveBackdrops: {}, complicationBackdrops: {} },
  journalId: "",
  endedAt: null,
  level: 0,
  phases: 4,
  currentPhase: 1,
  points: 0,
  researchPoints: 0,
  skillPoints: 0,
  skillPointGoal: 8,
  skillScoringMode: "shared",
  skillVictoryMode: "goal",
  skillPointsByActor: {},
  skillWinnerActorId: "",
  skillOutcome: "",
  orderedChallenges: false,
  skillDescription: "",
  playerDescription: "",
  infiltration: null,
  starship: null,
  researchThresholds: [],
  researchInterval: { value: 1, unit: "hour" },
  researchAdvanceWorldTime: false,
  progressClock: { enabled: false, clockId: "" },
  chaseType: "chase-down",
  currentRound: 1,
  opponentPosition: 1,
  subjectStartPosition: 1,
  opponentPace: 1,
  subjectTurnOrder: "before",
  obscureFutureObstacles: false,
  chaseObstacleOrder: "ordered",
  chaseDesignedPartySize: 4,
  promptAdvanceWhenAllActed: false,
  roundLimit: 0,
  dcVisibility: "exact",
  showResearchSkills: true,
  victoryText: "",
  failureText: "",
  victorySplashImage: "",
  victorySplashText: "You Win!",
  victorySplashMode: "automatic",
  chaseDescription: "",
  chaseSubject: { name: "Chase Objective", nickname: "", image: DEFAULT_CHALLENGE_IMAGE, label: "Quarry", actorId: "" },
  publicPoints: true,
  revealInfluenceRewardsDuringEncounter: true,
  influenceRewardsManuallyRevealed: false,
  status: "draft",
  discovery: [
    { id: "perception", label: "Perception", slug: "perception", dc: 14, dcModified: false, secret: false },
    { id: "diplomacy", label: "Diplomacy", slug: "diplomacy", dc: 14, dcModified: false, secret: false },
    { id: "secret", label: "Secret Discovery Skill", slug: "", dc: 14, dcModified: false, secret: true }
  ],
  influence: [],
  weakness: { label: "Weakness", description: "", value: 2, type: "circumstance", mode: "roll" },
  strength: { label: "Strength", description: "", value: -2, type: "circumstance", mode: "roll" },
  thresholds: [],
  participantIds: null,
  actorsActed: {},
  phaseActions: {},
  discoveries: {},
  activeEffects: [],
  checkLog: [],
  pendingDiscoveries: [],
  pendingChecks: [],
  history: []
};

const LANEKAR = {
  ...deepClone(DEFAULT_ENCOUNTER),
  id: "lanekar",
  name: "Lanekar, the Outcast",
  image: `modules/${MODULE_ID}/assets/lanekar-tiri-kitor.png`,
  npcs: [{ id: "lanekar-npc", name: "Lanekar, the Outcast", image: `modules/${MODULE_ID}/assets/lanekar-tiri-kitor.png`, actorId: "" }],
  activeNpcId: "lanekar-npc",
  level: 8,
  discovery: [
    { id: "perception", label: "Perception", slug: "perception", dc: 26, secret: false },
    { id: "diplomacy", label: "Diplomacy", slug: "diplomacy", dc: 24, secret: false },
    { id: "survival", label: "Survival", slug: "survival", dc: 21, secret: true }
  ],
  influence: [
    ["survival", "Survival", 21, false], ["nature", "Nature", 22, false],
    ["stealth", "Stealth", 23, false], ["diplomacy", "Diplomacy", 24, false],
    ["society", "Society", 25, false], ["medicine", "Medicine", 25, false],
    ["deception", "Deception", 27, false], ["intimidation", "Intimidation", 30, false],
    ["scouting-lore", "Scouting Lore", 19, true], ["warfare-lore", "Warfare Lore", 20, true],
    ["hobgoblin-lore", "Hobgoblin Lore", 20, true], ["blackfens-lore", "Blackfens Lore", 20, true],
    ["tiri-kitor-lore", "Tiri Kitor Lore", 21, true], ["dragon-lore", "Dragon Lore", 22, true],
    ["haunt-lore", "Haunt Lore", 23, true]
  ].map(([slug, label, dc, lore]) => ({ id: randomID(), slug, label, dc, dcModified: true, lore })),
  weakness: {
    label: "Prepare Them to Survive",
    description: "Concrete preparations for the tribe's survival rather than general promises.",
    value: 2,
    type: "circumstance"
  },
  strength: {
    label: "The Outcast's Sacred Office",
    description: "Pitying Lanekar, restoring him, asking him to advise the leaders, or disparaging the hunters.",
    value: -2,
    type: "circumstance"
  },
  thresholds: [
    { id: randomID(), points: 4, label: "Not a Threat", text: "Lanekar accepts that the party poses no danger to the Tiri Kitor.", boons: [{ id: randomID(), label: "Recognized by the Hunters", value: 1, type: "circumstance", mode: "roll", scope: "influence", skills: [], uses: 1, remaining: 1, optional: true, external: true }] },
    { id: randomID(), points: 9, label: "Proven Allies", text: "Lanekar accepts that the party genuinely intends to protect his people.", boons: [] },
    { id: randomID(), points: 15, label: "The Mad Mage's Secret", text: "Lanekar reveals the haunted complex and the safest route to it.", boons: [{ id: randomID(), label: "Lanekar's Route", value: 1, type: "circumstance", mode: "roll", scope: "external", skills: [], uses: 2, remaining: 2, optional: true, external: true }] },
    { id: randomID(), points: 24, label: "The Outcast's Counsel", text: "Lanekar reveals how best to approach the leaders of Starsong Hill.", boons: [{ id: randomID(), label: "Outcast's Insight", value: 2, type: "circumstance", mode: "roll", scope: "external", skills: [], uses: 3, remaining: 3, optional: true, external: true }] }
  ]
};

function peaceNpc({ id, name, discovery, influence, weakness, strength, background, appearance, personality, rewards = [] }) {
  return {
    id, name, actorId: "", image: "icons/svg/mystery-man.svg", points: 0,
    background, appearance, personality,
    discovery: discovery.map(([slug, label, dc, secret = false]) => ({ id: randomID(), slug, label, dc, dcModified: true, secret })),
    influence: influence.map(([slug, label, dc, lore = false]) => ({ id: randomID(), slug, label, dc, dcModified: true, lore })),
    weakness: weakness ?? { label: "Weakness", description: "", value: 0, type: "circumstance", mode: "dc" },
    strength: strength ?? { label: "Resistance", description: "", value: 0, type: "circumstance", mode: "dc" },
    thresholds: [
      { id: randomID(), points: 2, label: "Votes in Favor", text: `${name} agrees to the plan and votes in favor of the PCs.`, boons: [] },
      { id: randomID(), points: 4, label: "Personal Support", text: rewards[0]?.text ?? `${name} offers the PCs additional support.`, boons: rewards }
    ]
  };
}

const PEACE_TALKS = {
  ...deepClone(DEFAULT_ENCOUNTER),
  id: "peace-talks",
  name: "Peace Talks",
  encounterType: "multiple",
  image: "icons/svg/conversation.svg",
  phases: 5,
  publicPoints: true,
  discovery: [], influence: [], thresholds: [],
  weakness: { label: "Weakness", description: "", value: 0, type: "circumstance", mode: "dc" },
  strength: { label: "Resistance", description: "", value: 0, type: "circumstance", mode: "dc" },
  npcs: [
    peaceNpc({
      id: "tsiwak", name: "Tsiwak Eclipse Rider",
      discovery: [["art-lore", "Art Lore", 20, true], ["perception", "Perception", 26], ["scouting-lore", "Scouting Lore", 22, true], ["society", "Society", 24]],
      influence: [["art-lore", "Art Lore", 20, true], ["crafting", "Crafting (discussing pottery)", 20], ["performance", "Performance", 23], ["diplomacy", "Diplomacy", 24]],
      strength: { label: "Spoken Down To", description: "Speaking down to Tsiwak increases all of her Influence DCs by 2 for the rest of the encounter.", value: 2, type: "circumstance", mode: "dc" },
      background: "Head scout of the Lyrune-Quah who has traveled with Otehika for several years.",
      appearance: "Short hair braided close to her scalp and a black band tattooed across her eyes.", personality: "Serious, focused, quiet.",
      rewards: [{ id: randomID(), kind: "modifier", label: "Tsiwak's Support", description: "Tsiwak speaks privately with Grandmother Anpawi.", value: 1, type: "circumstance", mode: "roll", scope: "influence", skills: [], uses: 1, remaining: 1, activation: "automatic", active: true, targetNpcId: "anpawi", playerVisible: true, text: "Tsiwak lends her support when persuading Grandmother Anpawi." }]
    }),
    peaceNpc({
      id: "otehika", name: "Otehika Cinder Eater",
      discovery: [["horse-lore", "Horse Lore", 20, true], ["perception", "Perception", 26], ["society", "Society", 24]],
      influence: [["horse-lore", "Horse Lore", 20, true], ["diplomacy", "Diplomacy", 23], ["society", "Society", 24]],
      strength: { label: "Intimidating the Leaders", description: "Attempts to Intimidate Otehika or another leader cause all IP with Otehika to be lost. Use the manual IP control when triggered.", value: 0, type: "circumstance", mode: "narrative" },
      background: "A talented Sklar-Quah burn rider who traveled with Tsiwak as her guard.",
      appearance: "Their hair is scalp locked, apparently after catching fire.", personality: "Stubborn, brash, disorganized.",
      rewards: [{ id: randomID(), kind: "ip", label: "Encourages Uncle Memscut", description: "Otehika's enthusiasm wins Uncle Memscut's support.", value: 1, mode: "narrative", scope: "influence", skills: [], uses: 1, remaining: 1, activation: "manual", active: false, applied: false, targetNpcId: "memscut", playerVisible: true, text: "Gain 1 Influence Point with Uncle Memscut." }]
    }),
    peaceNpc({
      id: "datiti", name: "Grandmother Datiti",
      discovery: [["medicine", "Medicine", 20], ["perception", "Perception", 22], ["society", "Society", 24]],
      influence: [["medicine", "Medicine", 20], ["diplomacy", "Diplomacy", 24], ["nature", "Nature", 25]],
      strength: { label: "Disrespect", description: "Mocking or underestimating Grandmother Datiti immediately loses 1 IP with her. Use the manual IP control when triggered.", value: 0, type: "circumstance", mode: "narrative" },
      background: "An elderly Lyrune-Quah shaman and former adventuring wizard.",
      appearance: "Very long silver hair in wide braids threaded with large beads.", personality: "Sweet, wise, gentle.",
      rewards: [{ id: randomID(), kind: "narrative", label: "Eye of the Moonwarden", description: "Grandmother Datiti offers a treasured item after the bonfire.", value: 0, mode: "narrative", scope: "external", skills: [], uses: 0, remaining: 0, activation: "automatic", active: true, targetNpcId: "datiti", playerVisible: true, text: "Grandmother Datiti offers the PCs an eye of the moonwarden." }]
    }),
    peaceNpc({
      id: "anpawi", name: "Grandmother Anpawi",
      discovery: [["perception", "Perception", 26], ["religion", "Religion", 22], ["sarenrae-lore", "Sarenrae Lore", 20, true], ["shelyn-lore", "Shelyn Lore", 20, true], ["society", "Society", 24]],
      influence: [["sarenrae-lore", "Sarenrae Lore", 20, true], ["shelyn-lore", "Shelyn Lore", 20, true], ["religion", "Religion", 22], ["diplomacy", "Diplomacy", 23], ["society", "Society", 24]],
      weakness: { label: "Praise Tsiwak", description: "Praising Tsiwak's accomplishments and leadership reduces Grandmother Anpawi's Influence DCs by 2.", value: -2, type: "circumstance", mode: "dc" },
      background: "A Sklar-Quah shaman and the youngest shaman of her generation.",
      appearance: "Long dark hair shot with streaks of pure white, worn loose.", personality: "Stern, suspicious, traditionalist.",
      rewards: [{ id: randomID(), kind: "narrative", label: "Anpawi's Gifts", description: "Grandmother Anpawi offers valuable supplies after the bonfire.", value: 0, mode: "narrative", scope: "external", skills: [], uses: 0, remaining: 0, activation: "automatic", active: true, targetNpcId: "anpawi", playerVisible: true, text: "Grandmother Anpawi offers a cindergrass cloak and a Type II box of unspoiling." }]
    }),
    peaceNpc({
      id: "memscut", name: "Uncle Memscut",
      discovery: [["perception", "Perception", 26], ["seafaring-lore", "Seafaring Lore", 20, true], ["society", "Society", 24], ["survival", "Survival", 22]],
      influence: [["seafaring-lore", "Seafaring Lore", 20, true], ["survival", "Survival", 22], ["diplomacy", "Diplomacy", 25]],
      strength: { label: "Appeal to Belkzen Heritage", description: "Appeals to shared dromaar heritage raise Uncle Memscut's Influence DCs by 2 for one round.", value: 2, type: "circumstance", mode: "dc" },
      background: "A Shadde-Quah shaman from the shores of Varisia and friend of Grandmother Datiti.",
      appearance: "Bald, with an octopus tattoo across his scalp and small glasses.", personality: "Honorable, slow to speak, forthcoming.",
      rewards: [{ id: randomID(), kind: "modifier", label: "Memscut's Counsel", description: "Uncle Memscut asks Tsiwak about scouting farther into Belkzen.", value: 1, type: "circumstance", mode: "roll", scope: "influence", skills: [], uses: 1, remaining: 1, activation: "automatic", active: true, targetNpcId: "tsiwak", playerVisible: true, text: "Gain a +1 circumstance bonus to Influence Tsiwak on the next check." }]
    })
  ],
  activeNpcId: "tsiwak"
};

function researchSource(id, name, maximumPoints, checks, requirements = "", awards = {}) {
  return {
    id, name, actorId: "", image: "icons/svg/book.svg", points: 0, maximumPoints, availability: "available", requirements,
    researchInterval: "", awards: { criticalFailure: -1, failure: 0, success: 1, criticalSuccess: 2, ...awards },
    background: "", appearance: "", personality: "", discovery: [],
    influence: checks.map(([slug, label, dc, lore = false]) => ({ id: randomID(), slug, label, dc, dcModified: true, lore })),
    weakness: { label: "Assistance", description: "", value: 0, type: "circumstance", mode: "roll" },
    strength: { label: "Difficulty", description: "", value: 0, type: "circumstance", mode: "roll" }, thresholds: []
  };
}

const RESEARCHING_THE_EIGHTH = {
  ...deepClone(DEFAULT_ENCOUNTER),
  id: "researching-the-eighth", name: "Researching the Eighth", subsystemType: "research", encounterType: "multiple",
  image: "icons/svg/book.svg", phases: 4, publicPoints: true, researchPoints: 0,
  researchInterval: { value: 1, unit: "hour" }, discovery: [], influence: [], thresholds: [],
  npcs: [
    researchSource("workshop-journals", "Workshop Journals", 4, [["academia-lore", "Academia Lore", 20, true], ["library-lore", "Library Lore", 20, true], ["arcana", "Arcana", 22]], "A PC capable of reading Thassilonian studies the journals and books in the Spy's Workshop."),
    researchSource("prisoners-manifesto", "Prisoner's Manifesto", 4, [["academia-lore", "Academia Lore", 22, true], ["library-lore", "Library Lore", 22, true], ["arcana", "Arcana", 24]], "A PC capable of reading Thassilonian studies the scribbles carved into the oubliette walls."),
    researchSource("liralarues-notes", "Liralarue's Notes", 4, [["academia-lore", "Academia Lore", 24, true], ["library-lore", "Library Lore", 24, true], ["arcana", "Arcana", 26]], "A PC capable of reading Thassilonian studies Liralarue's marginal notes."),
    researchSource("religious-texts", "Religious Texts", 2, [["academia-lore", "Academia Lore", 24, true], ["library-lore", "Library Lore", 24, true], ["religion", "Religion", 26]], "A PC capable of reading Abyssal studies the religious collection."),
    researchSource("questioning-zalavexus", "Questioning Zalavexus", 4, [["deception", "Deception", 29], ["diplomacy", "Diplomacy", 27], ["intimidation", "Intimidation", 25]], "Question Zalavexus while he remains trapped; the skill reflects lying, promising freedom, or threatening him."),
    researchSource("workshop-texts", "Workshop Texts", 2, [["academia-lore", "Academia Lore", 26, true], ["library-lore", "Library Lore", 26, true], ["arcana", "Arcana", 28]], "A PC capable of reading Thassilonian studies the workbooks and marginalia in the collection."),
    researchSource("personal-library", "Liralarue's Personal Library", 4, [["academia-lore", "Academia Lore", 27, true], ["library-lore", "Library Lore", 27, true], ["arcana", "Arcana", 29]], "A PC capable of reading Thassilonian studies the books in Liralarue's bedroom."),
    researchSource("false-liralarue", "False Liralarue", 4, [["diplomacy", "Diplomacy", 29], ["intimidation", "Intimidation", 34]], "Interrogate the glabrezu that believes itself to be Liralarue.", { criticalFailure: -2 })
  ],
  activeNpcId: "workshop-journals",
  researchThresholds: [
    [2, "The Pit's Origin", "Karzoug ordered the hidden complex built as a regional spy network, overseen by Liralarue."],
    [4, "Crystal Discovery", "Liralarue found a divinatory crystal in the upper barracks."],
    [6, "Liralarue's Methods", "Liralarue relied on subterfuge and trickery more than raw magical power."],
    [8, "Hidden Laboratories", "She maintained deeper laboratories for variants of the clone ritual."],
    [10, "Changing Traditions", "She abandoned transmutation for divination, an unheard-of shift among Thassilonian wizards."],
    [12, "King Xin's Vision", "Her research suggested Xin imagined a cooperative Thassilon rather than one ruled by runelords."],
    [14, "The Song Key", "A clockwork songbird conceals a key capable of opening a deeper lock."],
    [16, "The Eighth School", "Liralarue sought an eighth Thassilonian school centered on divination and vainglory."],
    [18, "Reverse Engineering", "She hoped to transform the Pit into a runewell powered by divination."],
    [20, "The Clockwork Songbird", "Her notes explain how the songbird and its keyed song open the vault portal."],
    [22, "Earthfall Foreseen", "Liralarue foresaw Earthfall but could find no way to escape it."],
    [24, "Liralarue's Glimpse", "The party uncovers Liralarue's defensive divination and the method for teaching it during downtime."]
  ].map(([points, label, text]) => ({ id: randomID(), points, label, text, boons: points === 24 ? [narrativeReward("A PC can learn and teach Liralarue's Glimpse after 8 hours of downtime and a successful DC 30 Arcana check.", "", 0)] : [] }))
};

function chaseObstacle(id, name, points, checks, description, special = "") {
  return {
    id, name, nickname: "", actorId: "", image: "icons/svg/door-exit.svg", points: 0, baseMaximumPoints: points, maximumPoints: points,
    availability: "available", requirements: special, researchInterval: "",
    awards: { criticalFailure: -1, failure: 0, success: 1, criticalSuccess: 2 },
    background: description, appearance: "", personality: "", discovery: [],
    influence: checks.map(([slug, label, dc, lore = false]) => ({ id: randomID(), slug, label, dc, dcModified: true, lore })),
    weakness: { label: "Special Circumstance", description: special, value: 0, type: "circumstance", mode: "roll" },
    strength: { label: "", description: "", value: 0, type: "circumstance", mode: "roll" }, thresholds: []
  };
}

const WHERE_IS_THE_GOVERNOR = {
  ...deepClone(DEFAULT_ENCOUNTER),
  id: "where-is-the-governor", name: "Where Is the Governor?", subsystemType: "chase", encounterType: "multiple",
  image: "icons/svg/wing.svg", level: 7, publicPoints: true, phases: 5, currentRound: 1,
  chaseType: "chase-down", subjectStartPosition: 1, opponentPosition: 1, opponentPace: 1, subjectTurnOrder: "before", obscureFutureObstacles: false, roundLimit: 0, dcVisibility: "exact",
  victoryText: "The PCs catch Governor Heh before he reaches the safety of his fulu-warded manor.",
  failureText: "Governor Heh reaches his manor before the PCs can catch him.",
  chaseDescription: "The PCs pursue Governor Heh through downtown Willowshore before he can reach his fulu-warded manor.",
  chaseSubject: { name: "Governor Heh", nickname: "Governor Heh", image: "icons/svg/mystery-man.svg", label: "Quarry", actorId: "" },
  discovery: [], influence: [], thresholds: [],
  npcs: [
    chaseObstacle("governor-robes", "Where Is the Governor?", 7, [["society", "Society", 21], ["willowshore-lore", "Willowshore Lore", 19, true], ["stealth", "Stealth", 23], ["perception", "Perception", 25]], "The PCs learn that the governor is shopping at the Hand of Spring and try to approach without giving themselves away."),
    chaseObstacle("qi-zhongs-ire", "Qi Zhong's Ire", 3, [["religion", "Religion", 21], ["qi-zhong-lore", "Qi Zhong Lore", 21, true], ["diplomacy", "Diplomacy", 23], ["crafting", "Crafting", 25]], "Governor Heh desecrates the clinic's shrine, leaving Doctor Dami and his assistants to calm its irate phantom gecko guardian."),
    chaseObstacle("plowing-through-crowds", "Plowing Through Crowds", 4, [["intimidation", "Intimidation", 23], ["acrobatics", "Acrobatics", 25], ["athletics", "Athletics", 27]], "A dense crowd of haggling merchants and travelers blocks a narrow bridge while the governor slips through.", "A PC with a fly Speed, climb Speed, or another way to bypass crowd-created difficult terrain gains a +4 circumstance bonus."),
    chaseObstacle("which-way", "Which Way Did He Go?", 4, [["arcana", "Arcana", 23], ["occultism", "Occultism", 23], ["survival", "Survival", 25], ["perception", "Perception", 27]], "Governor Heh uses a scroll of illusory scene to create imperfect copies of himself throughout downtown Willowshore.", "A PC who succeeds at a DC 28 Will save to disbelieve gains a +4 circumstance bonus. Every PC gains it if the illusion is dispelled."),
    chaseObstacle("last-ditch-run", "Last-Ditch Run", 3, [["diplomacy", "Diplomacy", 23], ["deception", "Deception", 23], ["athletics", "Athletics", 25], ["intimidation", "Intimidation", 27]], "Manor Ward: with his manor in sight, the governor breaks into a sprint toward his fulu-warded home.", "For Athletics, Speed 35 feet grants +2; Speed 50 feet or teleporting ahead grants +4 circumstance.")
  ],
  activeNpcId: "governor-robes",
  activeEffects: [
    { id: randomID(), kind: "modifier", label: "Bypass the Crowds", description: "Fly Speed, climb Speed, or another way to bypass the crowd's difficult terrain.", value: 4, type: "circumstance", mode: "roll", scope: "chase", skills: [], uses: 999, remaining: 999, activation: "manual", targetNpcId: "plowing-through-crowds" },
    { id: randomID(), kind: "modifier", label: "Disbelieved or Dispelled Illusion", description: "Succeeded at the Will save, or the illusion has been dispelled.", value: 4, type: "circumstance", mode: "roll", scope: "chase", skills: [], uses: 999, remaining: 999, activation: "manual", targetNpcId: "which-way" },
    { id: randomID(), kind: "modifier", label: "Speed 35 Feet", description: "Applies to Athletics.", value: 2, type: "circumstance", mode: "roll", scope: "chase", skills: ["athletics"], uses: 999, remaining: 999, activation: "manual", targetNpcId: "last-ditch-run" },
    { id: randomID(), kind: "modifier", label: "Speed 50 Feet or Teleport", description: "Applies to Athletics instead of Speed 35 Feet.", value: 4, type: "circumstance", mode: "roll", scope: "chase", skills: ["athletics"], uses: 999, remaining: 999, activation: "manual", targetNpcId: "last-ditch-run" }
  ]
};

const ABEO_MARKET_CHASE_TEXT = `THROWN POWDER OBSTACLE 5
Chase Points 5; Overcome DC 20
Acrobatics or Athletics to avoid
the powder, DC 18 Crafting
to recognize the threat of the
powder and shield the eyes early
Abeo throws a bunch of alchemical powders into the air, obscuring vision and making a huge mess that’s difficult to navigate.
CROWDED MARKET OBSTACLE 5
Abeo
Chase Points 5; Overcome DC 20 Acrobatics or Athletics to weave or push through the crowd, DC 18 Society to follow the flow
It’s difficult to maneuver through the bustling market.
TWISTING ALLEYWAYS OBSTACLE 5
Chase Points 5; Overcome DC 22 Perception to navigate, DC 18 Society to know the neighborhood
These tight, dense alleyways are filled with objects that threaten to trip and confuse people rushing through.
BUSY CANAL OBSTACLE 5
Chase Points 5; Overcome DC 20 Acrobatics to vault across using poles or hanging lines, DC 18 Athletics to leap from boat to boat
Clotheslines hang across this narrow section of the canal, which is filled with boats carrying bird cages, stacks of pottery, and other impediments.
GUARDED GATE OBSTACLE 5
Chase Points 5; Overcome DC 25 Athletics to run past the guards and climb, DC 18 Deception or Diplomacy to convince the guards to open up the gates, DC 20 Stealth to slip past the guards
A metal gate and a few bored guards are meant to keep unwanted visitors out of this affluent neighborhood.
CARNIVOROUS GARDENS OBSTACLE 5
Chase Points 5; Overcome DC 20 Acrobatics to weave past snapping plants, DC 18 Nature to trick the carnivorous plants, DC 22 Survival to plot a clear path
The chase leads through a lush garden full of large carnivorous plants, all of which take a keen interest in anyone who passes through.`;

const parsedAbeoChase = parseChaseObstacles(ABEO_MARKET_CHASE_TEXT);
const ABEO_MARKET_CHASE = {
  ...deepClone(DEFAULT_ENCOUNTER),
  id: "abeo-market-chase", name: "Abeo's Market Chase", subsystemType: "chase", encounterType: "multiple",
  image: "icons/svg/wing.svg", level: parsedAbeoChase.level || 5, publicPoints: true, phases: parsedAbeoChase.obstacles.length, currentRound: 1,
  chaseType: "chase-down", subjectStartPosition: 1, opponentPosition: 1, opponentPace: 1, subjectTurnOrder: "before", obscureFutureObstacles: false, roundLimit: 0, dcVisibility: "exact",
  victoryText: "The PCs catch Abeo.", failureText: "Abeo escapes.",
  chaseDescription: "The PCs pursue Abeo through a market, twisting alleys, canals, guarded streets, and dangerous gardens.",
  chaseSubject: { name: "Abeo", nickname: "Abeo", image: "icons/svg/mystery-man.svg", label: "Quarry", actorId: "" },
  discovery: [], influence: [], thresholds: [], npcs: parsedAbeoChase.obstacles,
  activeNpcId: parsedAbeoChase.obstacles[0]?.id ?? "", activeEffects: []
};

function encounterRecordFlag(record) {
  return record?.getFlag?.(MODULE_ID, "record") ?? false;
}

function encounterRecordDocuments() {
  return game.journal?.filter?.(encounterRecordFlag) ?? [];
}

function encounterRecordFor(id) {
  return encounterRecordDocuments().find((record) => record.getFlag(MODULE_ID, "encounterId") === id) ?? null;
}

function encounterFolderDocuments() {
  return game.folders?.filter?.((folder) => folder.type === "JournalEntry" && folder.getFlag(MODULE_ID, "encounterFolder")) ?? [];
}

function encounterRootFolder() {
  return game.folders?.find?.((folder) => folder.type === "JournalEntry" && folder.getFlag(MODULE_ID, "encounterRoot")) ?? null;
}

function markRemovedEncounterProperties(next, previous) {
  if (!next || !previous || typeof next !== "object" || typeof previous !== "object" || Array.isArray(next) || Array.isArray(previous)) return;
  for (const [key, oldValue] of Object.entries(previous)) {
    if (!(key in next)) {
      next[`-=${key}`] = null;
      continue;
    }
    markRemovedEncounterProperties(next[key], oldValue);
  }
}

class Store {
  static all() {
    // Players are intentionally not owners of the private Journal records.
    // This replicated setting contains the existing player-safe encounter
    // payload and keeps active encounter panels synchronized.
    if (!game.user.isGM) return deepClone(game.settings.get(MODULE_ID, SETTINGS.encounters) ?? {});
    const records = encounterRecordDocuments();
    if (records.length) {
      return Object.fromEntries(records.map((record) => [
        record.getFlag(MODULE_ID, "encounterId"),
        {
          ...deepClone(record.getFlag(MODULE_ID, "data") ?? {}),
          // Native directory drag-and-drop changes JournalEntry.folder. Make
          // the document authoritative so a later editor save cannot undo it.
          folderId: record.folder?.id ?? record.folder ?? "",
          recordId: record.id
        }
      ]).filter(([id, encounter]) => id && encounter?.id));
    }
    // Keep this read-only fallback until every existing world has migrated.
    return deepClone(game.settings.get(MODULE_ID, SETTINGS.encounters) ?? {});
  }
  static activeId() { return game.settings.get(MODULE_ID, SETTINGS.active) ?? ""; }
  static get(id = this.activeId()) {
    const encounter = this.all()[id] ?? null;
    return encounter ? normalizeEncounterCollections(encounter) : null;
  }
  static async save(encounter) {
    normalizeEncounterCollections(encounter);
    if (game.user.isGM) {
      try { await syncEncounterProgressClocks(encounter); }
      catch (error) { reportProgressClockError(error); }
    }
    let record = encounterRecordFor(encounter.id);
    if (!record) {
      record = await JournalEntry.create({
        name: encounter.name,
        folder: encounter.folderId || null,
        ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
        flags: { [MODULE_ID]: { record: true, encounterId: encounter.id, data: {} } }
      });
      encounter.recordId = record.id;
    }
    // Foundry merges nested flag objects. Include its supported deletion
    // markers for properties removed from state, so empty maps such as
    // actorsActed replace their prior entries instead of retaining them.
    const recordData = deepClone(encounter);
    markRemovedEncounterProperties(recordData, record.getFlag(MODULE_ID, "data") ?? {});
    record = await record.update({
      name: encounter.name,
      img: encounter.image,
      folder: encounter.folderId || null,
      flags: { [MODULE_ID]: { record: true, encounterId: encounter.id, data: recordData } }
    });
    const replicated = deepClone(game.settings.get(MODULE_ID, SETTINGS.encounters) ?? {});
    replicated[encounter.id] = deepClone(encounter);
    await game.settings.set(MODULE_ID, SETTINGS.encounters, replicated);
    if (game.user.isGM) await syncEncounterJournal(encounter);
    // A first journal sync can allocate the public archive ID. Persist it to
    // the private record without ever exposing encounter mechanics to players.
    if (record && record.getFlag(MODULE_ID, "data")?.journalId !== encounter.journalId) {
      await record.update({ flags: { [MODULE_ID]: { record: true, encounterId: encounter.id, data: deepClone(encounter) } } });
    }
    Hooks.callAll("influenceEncounterUpdated", encounter.id);
    // Private record Journals deliberately do not synchronize to players.
    // The existing socket refresh replaces the old world-setting broadcast.
    if (game.user.isGM) game.socket.emit(SOCKET, { action: "refresh" });
  }
  static async remove(id) {
    const encounter = this.get(id);
    if (game.user.isGM && encounter) {
      try { await removeEncounterProgressClocks(encounter); }
      catch (error) { reportProgressClockError(error); }
    }
    if (this.activeId() === id) await game.settings.set(MODULE_ID, SETTINGS.active, "");
    const record = encounterRecordFor(id);
    if (record) await record.delete();
    const replicated = deepClone(game.settings.get(MODULE_ID, SETTINGS.encounters) ?? {});
    delete replicated[id];
    await game.settings.set(MODULE_ID, SETTINGS.encounters, replicated);
  }
  static async setActive(id) { await game.settings.set(MODULE_ID, SETTINGS.active, id); }
}

let progressClockWarningShown = false;

function progressClockDatabase() {
  if (!game.modules.get("global-progress-clocks")?.active) return null;
  const database = window.clockDatabase;
  return database?.get && database?.addClock && database?.update && database?.delete ? database : null;
}

function applyProgressClockVisibility() {
  document.getElementById(`${MODULE_ID}-clock-visibility`)?.remove();
  if (game.settings.get(MODULE_ID, SETTINGS.showProgressClocks)) return;
  const style = document.createElement("style");
  style.id = `${MODULE_ID}-clock-visibility`;
  style.textContent = "#clock-panel { display: none !important; }";
  document.head.append(style);
}

function reportProgressClockError(error) {
  console.warn(`${MODULE_ID} | Global Progress Clocks integration failed; encounter data was still saved.`, error);
  if (progressClockWarningShown) return;
  progressClockWarningShown = true;
  ui.notifications.warn("The encounter was saved, but its Global Progress Clock could not be updated.");
}

async function removeEncounterProgressClocks(encounter) {
  const database = progressClockDatabase();
  if (!database || !encounter) return;
  const ids = new Set([
    encounter.progressClock?.clockId,
    encounter.infiltration?.awareness?.clock?.clockId,
    ...(encounter.npcs ?? []).map((npc) => npc.progressClockId),
    ...[...database.values()].filter((clock) => clock.sourceModule === MODULE_ID && clock.sourceEncounterId === encounter.id).map((clock) => clock.id)
  ].filter(Boolean));
  const stored = deepClone(game.settings.get("global-progress-clocks", "activeClocks") ?? {});
  for (const id of ids) delete stored[id];
  await game.settings.set("global-progress-clocks", "activeClocks", stored);
  database.refresh?.();
  game.socket?.emit(SOCKET, { action: "progress-clock-refresh" });
  if (encounter.progressClock) encounter.progressClock.clockId = "";
  if (encounter.infiltration?.awareness?.clock) encounter.infiltration.awareness.clock.clockId = "";
  for (const npc of encounter.npcs ?? []) npc.progressClockId = "";
}

async function syncEncounterProgressClocks(encounter) {
  const database = progressClockDatabase();
  if (!database) return;
  const unsupportedSkillClock = encounter.subsystemType === "skill" && (encounter.skillScoringMode === "individual" || encounter.skillVictoryMode === "gm");
  const infiltrationClockEnabled = encounter.subsystemType === "infiltration" && encounter.infiltration?.awareness?.clock?.enabled;
  const shouldDisplay = (encounter.progressClock?.enabled || infiltrationClockEnabled) && !unsupportedSkillClock && ["active", "paused"].includes(encounter.status);
  if (!shouldDisplay) return removeEncounterProgressClocks(encounter);
  const clocks = [];
  if (encounter.subsystemType === "infiltration") {
    encounter.progressClock.clockId = "";
    encounter.infiltration.awareness.clock.clockId ||= randomID();
    const value = Math.max(0, Number(encounter.infiltration.awareness.points) || 0);
    const max = Math.min(99, Math.max(1, Number(encounter.infiltration.awareness.maximum) || 20, value));
    clocks.push({ id: encounter.infiltration.awareness.clock.clockId, name: `${encounter.name} — Awareness`, value: Math.min(max, value), max });
  } else if (["research", "skill"].includes(encounter.subsystemType)) {
    encounter.progressClock.clockId ||= randomID();
    const thresholdMaximum = Math.max(0, ...encounter.researchThresholds.map((threshold) => Number(threshold.points) || 0));
    const sourceMaximum = encounter.npcs.reduce((total, source) => total + (Number(source.maximumPoints) || 0), 0);
    const value = encounter.subsystemType === "skill" ? Number(encounter.skillPoints) || 0 : Number(encounter.researchPoints) || 0;
    const configuredMaximum = encounter.subsystemType === "skill" ? encounter.skillPointGoal : Math.max(thresholdMaximum, sourceMaximum);
    const max = Math.min(99, Math.max(1, configuredMaximum, value));
    clocks.push({ id: encounter.progressClock.clockId, name: encounter.name, value: Math.min(max, Math.max(0, value)), max });
  } else {
    encounter.progressClock.clockId = "";
    for (const npc of encounter.npcs) {
      npc.progressClockId ||= randomID();
      const thresholdMaximum = Math.max(0, ...npc.thresholds.map((threshold) => Number(threshold.points) || 0));
      const max = Math.min(99, Math.max(1, thresholdMaximum, Number(npc.points) || 0));
      clocks.push({ id: npc.progressClockId, name: targetDisplayName(npc), value: Math.min(max, Math.max(0, Number(npc.points) || 0)), max });
    }
  }
  const desiredIds = new Set(clocks.map((clock) => clock.id));
  const stored = deepClone(game.settings.get("global-progress-clocks", "activeClocks") ?? {});
  for (const [id, clock] of Object.entries(stored)) {
    if (clock.sourceModule === MODULE_ID && clock.sourceEncounterId === encounter.id && !desiredIds.has(id)) delete stored[id];
  }
  for (const clock of clocks) {
    const data = { ...clock, type: "points", private: false, sourceModule: MODULE_ID, sourceEncounterId: encounter.id };
    stored[data.id] = foundry.utils.mergeObject(stored[data.id] ?? {}, data, { inplace: false, overwrite: true });
  }
  await game.settings.set("global-progress-clocks", "activeClocks", stored);
  database.refresh?.();
  game.socket?.emit(SOCKET, { action: "progress-clock-refresh" });
}

class FolderStore {
  static all() {
    return encounterFolderDocuments();
  }
  static async save(folders) {
    // Compatibility bridge for the few editor call sites that predate real
    // Folder documents. New directory operations are handled by Foundry.
    for (const folder of folders) {
      const existing = game.folders.get(folder.id);
      if (existing) await existing.update(folder);
      else await Folder.create({ ...folder, type: "JournalEntry", flags: { [MODULE_ID]: { encounterFolder: true } } });
    }
  }
}

// Retained only while non-GM clients display the active-encounter summary.
// The GM directory itself now reads actual Folder documents.
let influenceSidebarSearch = "";
const collapsedInfluenceFolders = new Set();

async function migrateEncounterStorage() {
  if (!game.user.isGM || game.settings.get(MODULE_ID, SETTINGS.storageVersion) >= 2) return;
  const legacy = deepClone(game.settings.get(MODULE_ID, SETTINGS.encounters) ?? {});
  const legacyFolders = indexedArray(deepClone(game.settings.get(MODULE_ID, SETTINGS.folders) ?? []));
  if (!Object.keys(legacy).length && !legacyFolders.length) {
    await game.settings.set(MODULE_ID, SETTINGS.storageVersion, 2);
    return;
  }

  let root = encounterRootFolder();
  if (!root) {
    root = await Folder.create({
      name: "Influence Encounters",
      type: "JournalEntry",
      sorting: "a",
      color: "#6b5d4d",
      flags: { [MODULE_ID]: { encounterRoot: true } }
    });
  }
  const folderMap = new Map();
  for (const legacyFolder of legacyFolders) {
    let folder = encounterFolderDocuments().find((entry) => entry.getFlag(MODULE_ID, "legacyId") === legacyFolder.id);
    if (!folder) {
      folder = await Folder.create({
        name: legacyFolder.name || "Folder",
        type: "JournalEntry",
        // Encounter folders are true root-level JournalEntry folders. The
        // private root marker is only a migration sentinel; it is never a
        // wrapper the GM has to click through.
        folder: null,
        sorting: legacyFolder.sorting === "m" ? "m" : "a",
        color: legacyFolder.color || "#000000",
        flags: { [MODULE_ID]: { encounterFolder: true, legacyId: legacyFolder.id } }
      });
    }
    folderMap.set(legacyFolder.id, folder.id);
  }
  for (const source of Object.values(legacy)) {
    const encounter = normalizeEncounterCollections(deepClone(source));
    if (!encounter?.id || encounterRecordFor(encounter.id)) continue;
    encounter.folderId = folderMap.get(encounter.folderId) || "";
    const record = await JournalEntry.create({
      name: encounter.name,
      img: encounter.image,
      folder: encounter.folderId || null,
      ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
      flags: { [MODULE_ID]: { record: true, encounterId: encounter.id, data: encounter } }
    });
    encounter.recordId = record.id;
    await record.update({ flags: { [MODULE_ID]: { record: true, encounterId: encounter.id, data: encounter } } });
  }
  await game.settings.set(MODULE_ID, SETTINGS.storageVersion, 2);
}

function participantPortrait(actor) {
  return actor?.prototypeToken?.texture?.src || actor?.img || "icons/svg/mystery-man.svg";
}

function participantDisplayName(encounter, actor) {
  return String(encounter?.participantNicknames?.[actor?.id] ?? "").trim() || actor?.name || "Participant";
}

function targetDisplayName(npc) {
  return String(npc?.nickname ?? "").trim() || npc?.name || "Target";
}

function researchActorState(source, actorId) {
  const record = source?.researchByActor?.[actorId] ?? { points: 0, availability: "available" };
  const points = Math.max(0, Number(record.points) || 0);
  const maximum = Math.max(0, Number(source?.maximumPointsPerActor) || 0);
  const availability = record.availability === "unavailable" ? "unavailable" : maximum && points >= maximum ? "exhausted" : "available";
  return { points, maximum, availability, available: availability === "available" };
}

function researchSourceAvailableForActor(source, actorId) {
  if (!source || source.availability !== "available" || (source.maximumPoints && source.points >= source.maximumPoints)) return false;
  return researchActorState(source, actorId).available;
}

function chaseVictoryMessage(encounter) {
  if (encounter?.chaseType === "beat-clock") return encounter?.victoryText || "The party escapes in time!";
  const role = String(encounter?.chaseSubject?.label ?? "").trim();
  const isQuarry = encounter?.chaseType === "chase-down" || /quarry/i.test(role);
  if (!isQuarry) return encounter?.victoryText || "You won the chase!";
  const name = String(encounter?.chaseSubject?.nickname ?? "").trim() || String(encounter?.chaseSubject?.name ?? "").trim();
  return name && name !== "Chase Objective" ? `You caught ${name}!` : "You caught the quarry!";
}

function chaseFailureMessage(encounter) {
  if (encounter?.failureText) return encounter.failureText;
  if (encounter?.chaseType === "beat-clock") return "Time runs out before the party can escape.";
  const role = String(encounter?.chaseSubject?.label ?? "").trim();
  const pursuer = encounter?.chaseType === "run-away" || /pursuer/i.test(role);
  const name = String(encounter?.chaseSubject?.nickname ?? "").trim() || String(encounter?.chaseSubject?.name ?? "").trim();
  if (pursuer) return name && name !== "Chase Objective" ? `${name} caught the party.` : "The pursuer caught the party.";
  return name && name !== "Chase Objective" ? `${name} escaped.` : "The quarry escaped.";
}

function influenceRewardSections(thresholds) {
  return thresholds.map((threshold) => {
    const visibleBoons = (threshold.boons ?? []).filter((boon) => boon.playerVisible);
    const boonList = visibleBoons.length
      ? `<ul>${visibleBoons.map((boon) => `<li><strong>${esc(boon.label)}</strong>${boon.description || boon.text ? ` — ${esc(boon.description || boon.text)}` : ""}</li>`).join("")}</ul>`
      : "";
    return `<section><h4>${esc(threshold.label || "Reward")}</h4>${threshold.text ? `<p>${esc(threshold.text)}</p>` : ""}${boonList}</section>`;
  }).join("");
}

function influenceRewardsAreVisible(encounter) {
  return encounter?.subsystemType !== "influence"
    || encounter.revealInfluenceRewardsDuringEncounter !== false
    || !!encounter.influenceRewardsManuallyRevealed
    || encounter.status === "complete";
}

async function announceInfluenceRewards(encounter, heading = "Influence Outcomes") {
  const sections = encounter.npcs.map((npc) => {
    const reached = npc.thresholds.filter((threshold) => npc.points >= threshold.points);
    return reached.length ? `<section><h3>${esc(targetDisplayName(npc))}</h3>${influenceRewardSections(reached)}</section>` : "";
  }).join("");
  if (!sections) return;
  await ChatMessage.create({
    content: `<div class="influence-chat influence-result influence-reward"><strong>${esc(heading)}</strong>${sections}</div>`,
    style: CONST.CHAT_MESSAGE_STYLES.OOC,
    flags: { [MODULE_ID]: { messageKind: "result" } }
  });
}

async function actorFromDropEvent(event) {
  let data = {};
  try {
    data = TextEditor.getDragEventData(event);
  } catch (_error) {
    try { data = JSON.parse(event.dataTransfer?.getData("text/plain") || "{}"); } catch (_parseError) { return null; }
  }
  let actor = null;
  if (data.uuid) {
    const document = await fromUuid(data.uuid);
    actor = document?.documentName === "Token" ? document.actor : document?.documentName === "Actor" ? document : null;
  }
  return actor ?? (data.actorId ? game.actors.get(data.actorId) : null);
}

async function documentFromDropEvent(event) {
  let data = {};
  try { data = TextEditor.getDragEventData(event); }
  catch (_error) { try { data = JSON.parse(event.dataTransfer?.getData("text/plain") || "{}"); } catch (_parseError) { return null; } }
  return data.uuid ? fromUuid(data.uuid) : null;
}

function findBoon(encounter, boonId) {
  return [...encounter.npcs.flatMap((npc) => npc.thresholds), ...(encounter.researchThresholds ?? [])]
    .flatMap((threshold) => threshold.boons).find((boon) => boon.id === boonId);
}

function publicEncounterHtml(encounter) {
  const research = encounter.subsystemType === "research";
  const chase = encounter.subsystemType === "chase";
  const skillEncounter = encounter.subsystemType === "skill";
  const skillScores = skillEncounter && encounter.skillScoringMode === "individual"
    ? `<section><h2>Individual Scores</h2><ul>${encounterParticipants(encounter).map((actor) => `<li><strong>${esc(participantDisplayName(encounter, actor))}</strong> — ${skillActorPoints(encounter, actor.id)} SP</li>`).join("")}</ul></section>`
    : "";
  const results = skillEncounter ? encounter.npcs.map((challenge) => `<section><h3>${esc(targetDisplayName(challenge))}</h3>${challenge.background ? `<p>${esc(challenge.background)}</p>` : ""}</section>`).join("") : chase ? encounter.npcs.map((obstacle) => `<section><h3>${esc(targetDisplayName(obstacle))} — ${obstacle.points}/${obstacle.maximumPoints} CP</h3>${obstacle.background ? `<p>${esc(obstacle.background)}</p>` : ""}</section>`).join("") : research ? encounter.npcs.filter((source) => source.availability !== "hidden").map((source) =>
    `<section><h3>${esc(targetDisplayName(source))}${encounter.publicPoints ? ` — ${source.points}${source.maximumPoints ? `/${source.maximumPoints}` : ""} RP` : ""}</h3>${source.background ? `<p>${esc(source.background)}</p>` : ""}</section>`).join("") : encounter.npcs.map((npc) => {
    const reached = npc.thresholds.filter((threshold) => npc.points >= threshold.points);
    const rewards = reached.map((threshold) => `<article><h4>${esc(threshold.label)}</h4><p>${esc(threshold.text)}</p>${threshold.boons?.filter((boon) => boon.playerVisible).length ? `<ul>${threshold.boons.filter((boon) => boon.playerVisible).map((boon) => `<li><strong>${esc(boon.label)}</strong>${boon.description ? ` — ${esc(boon.description)}` : ""}</li>`).join("")}</ul>` : ""}</article>`).join("");
    return `<section><h3>${esc(targetDisplayName(npc))}${encounter.publicPoints ? ` — ${npc.points} IP` : ""}</h3>${npc.appearance ? `<p><strong>Appearance:</strong> ${esc(npc.appearance)}</p>` : ""}${rewards}</section>`;
  }).join("");
  const rows = encounter.checkLog.map((entry) => {
    const details = (entry.details ?? []).map(concealDiscoveryDC);
    const detailHtml = details.length ? `<ul>${details.map((detail) => `<li>${esc(detail)}</li>`).join("")}</ul>` : "";
    return `<tr><td>${esc(entry.actorName)}</td><td>${esc(entry.npcName ?? "")}</td><td>${entry.type === "research" ? "Research" : entry.type === "chase" ? "Chase" : entry.type === "skill" ? "Skill" : entry.type === "discovery" ? "Discovery" : "Influence"}</td><td>${esc(entry.skillLabel)}</td><td>${esc(String(entry.outcome).replace(/ — Invalid Discovery Skill$/, ""))}${detailHtml}</td></tr>`;
  }).join("");
  const status = encounter.endedAt ? "Completed" : encounter.status === "paused" ? "Paused" : "In Progress";
  const discoveries = research ? encounter.researchThresholds.filter((threshold) => threshold.points <= encounter.researchPoints).map((threshold) => `<article><h4>${esc(threshold.label)} — ${threshold.points} RP</h4><p>${esc(threshold.text)}</p></article>`).join("") : "";
  const skillStatus = encounter.skillScoringMode === "individual"
    ? `${encounter.skillVictoryMode === "goal" ? `Individual goal ${encounter.skillPointGoal} SP` : "GM-decided outcome"} · Round ${encounter.currentRound}${encounter.roundLimit ? `/${encounter.roundLimit}` : ""}`
    : `${encounter.skillPoints}${encounter.skillVictoryMode === "goal" ? `/${encounter.skillPointGoal}` : ""} SP · Round ${encounter.currentRound}${encounter.roundLimit ? `/${encounter.roundLimit}` : ""}`;
  return `<article class="influence-encounter-archive"><h1>${esc(encounter.name)}</h1><p><strong>${status}</strong> · ${research ? `${encounter.researchPoints} RP · ${encounter.researchInterval.value} ${esc(encounter.researchInterval.unit)} interval` : skillEncounter ? skillStatus : chase ? `Round ${encounter.currentRound}` : `Phase ${encounter.currentPhase} of ${encounter.phases}`}</p><section><h2>${research ? "Sources" : skillEncounter ? "Challenges" : chase ? "Obstacles" : "Targets and Results"}</h2>${results}</section>${skillScores}${research ? `<section><h2>Discoveries</h2>${discoveries}</section>` : ""}<section><h2>Check Log</h2>${rows ? `<table><thead><tr><th>PC</th><th>Target</th><th>Check</th><th>Skill</th><th>Outcome</th></tr></thead><tbody>${rows}</tbody></table>` : "<p>No checks have been completed.</p>"}</section></article>`;
}

function encounterJournalName(encounter) {
  const type = encounter.subsystemType === "research" ? "Research"
    : encounter.subsystemType === "chase" ? "Chase"
      : encounter.subsystemType === "skill" ? "Skill Encounter"
        : encounter.subsystemType === "starship" ? "Starship Encounter"
          : "Influence";
  return `${type}: ${encounter.name}${encounter.status === "paused" ? " (Paused)" : ""}`;
}

async function syncEncounterJournal(encounter) {
  if (!encounter?.id || !game.user.isGM) return;
  let journal = encounter.journalId ? game.journal.get(encounter.journalId) : null;
  if (!journal) {
    journal = await JournalEntry.create({
      name: encounterJournalName(encounter),
      ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
      flags: { [MODULE_ID]: { encounterId: encounter.id, archive: true } }
    });
    if (!journal) return;
    encounter.journalId = journal.id;
  }
  const journalName = encounterJournalName(encounter);
  if (journal.name !== journalName) await journal.update({ name: journalName });
  const content = publicEncounterHtml(encounter);
  const page = journal.pages.find((entry) => entry.getFlag(MODULE_ID, "encounterArchive"));
  const pageData = { name: "Encounter Record", type: "text", text: { content, format: CONST.JOURNAL_ENTRY_PAGE_FORMATS?.HTML ?? 1 }, flags: { [MODULE_ID]: { encounterArchive: true } } };
  if (page) await page.update(pageData);
  else await journal.createEmbeddedDocuments("JournalEntryPage", [pageData]);
  if (encounter.endedAt && journal.ownership.default !== CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER) {
    await journal.update({ ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER } });
  } else if (!encounter.endedAt && journal.ownership.default !== CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE) {
    await journal.update({ ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE } });
  }
}

function snapshotState(encounter) {
  const copy = deepClone(encounter);
  copy.history = [];
  return copy;
}

function snapshot(encounter, label, { kind = "state" } = {}) {
  encounter.history ??= [];
  const entry = { id: randomID(), at: Date.now(), label, kind, state: snapshotState(encounter) };
  encounter.history.push(entry);
  if (encounter.history.length > 50) encounter.history.shift();
  return entry;
}

function isCheckSnapshot(entry) {
  return entry?.kind === "check";
}

function finishCheckSnapshot(encounter, entry) {
  entry.afterState = snapshotState(encounter);
}

function restoreLastCheck(encounter, entry) {
  // Restore the exact runtime state immediately before this roll. Lifecycle
  // and editor data stay put, while every roll-derived value is rewound.
  const state = entry?.state;
  if (!state) return false;
  const runtimeFields = [
    "npcs", "activeNpcId", "actorsActed", "pendingChecks", "pendingDiscoveries",
    "checkLog", "activeEffects", "researchPoints", "skillPoints", "skillPointsByActor",
    "skillWinnerActorId", "skillOutcome", "chaseOutcome", "infiltration", "starship"
  ];
  for (const field of runtimeFields) if (Object.hasOwn(state, field)) encounter[field] = deepClone(state[field]);
  encounter.history = (encounter.history ?? []).filter((candidate) => candidate.id !== entry.id);
  return true;
}

function discardUndoneCheckRequest(encounter, entry) {
  // A resolution snapshot is taken after the player has rolled, so restoring
  // it also restores that request in its "awaiting final result" state. Undo
  // is a clean do-over: remove only the request belonging to the undone check
  // and leave every unrelated queued request alone.
  const requestId = entry?.afterState?.checkLog
    ?.find((log) => log.correctionSnapshotId === entry.id)?.correctionRequestId;
  if (!requestId) return;
  encounter.pendingChecks = (encounter.pendingChecks ?? []).filter((request) => request.id !== requestId);
}

async function undoLastResolvedRoll(encounter) {
  if (!game.user.isGM) return;
  const entry = [...(encounter.history ?? [])].reverse().find(isCheckSnapshot);
  if (!entry) return ui.notifications.info("No resolved roll is available to undo.");
  restoreLastCheck(encounter, entry);
  discardUndoneCheckRequest(encounter, entry);
  await Store.save(encounter);
  game.socket.emit(SOCKET, { action: "refresh" });
  tracker?.render({ force: true });
  renderInfluenceSidebar();
  renderCinematicHud();
  ui.notifications.info(`Undid roll: ${entry.label}. The PC can make that check again.`);
}

function balancedChasePoints(basePoints, participantCount, designedPartySize) {
  return Math.max(1, Math.ceil((Math.max(1, Number(basePoints) || 1) * Math.max(1, participantCount)) / Math.max(1, designedPartySize)));
}

function actorStatisticModifier(actor, skill) {
  const statistic = skill?.slug === "attack"
    ? starshipSimpleRangedStatistic(actor)
    : skillStatistic(actor, skill.slug, skill.label);
  const value = Number(statistic?.mod ?? statistic?.check?.mod ?? statistic?.modifier ?? statistic?.value);
  return Number.isFinite(value) ? value : null;
}

const roundAdvancePrompts = new Set();
async function maybePromptRoundAdvance(encounter) {
  if (!game.user.isGM || !encounter?.promptAdvanceWhenAllActed || !["influence", "research", "chase", "skill", "infiltration"].includes(encounter.subsystemType)) return;
  if (encounter.status !== "active" || encounter.chaseOutcome || encounter.skillOutcome || encounter.pendingChecks?.length) return;
  if (encounter.subsystemType === "influence" && encounter.currentPhase >= encounter.phases) return;
  const participants = encounterParticipants(encounter);
  if (!participants.length || !participants.every((actor) => encounter.actorsActed?.[actor.id])) return;
  const roundNumber = encounter.subsystemType === "influence" ? encounter.currentPhase : encounter.currentRound;
  const unit = encounter.subsystemType === "influence" ? "phase" : encounter.subsystemType === "research" ? "research interval" : "round";
  const key = `${encounter.id}:${unit}:${roundNumber}`;
  if (roundAdvancePrompts.has(key)) return;
  roundAdvancePrompts.add(key);
  try {
    const advance = await DialogV2.confirm({ window: { title: `${unit.titleCase()} Complete` }, rejectClose: false, content: `<p>All participating PCs have acted in ${unit} ${roundNumber}. Advance to the next ${unit}?</p>` });
    if (advance) await tracker?._action({ currentTarget: { dataset: { action: encounter.subsystemType === "influence" ? "advance" : "next-round" } } });
  } finally {
    roundAdvancePrompts.delete(key);
  }
}

function encounterIntervalSeconds(interval) {
  const value = Math.max(1, Number(interval?.value) || 1);
  return value * ({ minute: 60, hour: 3600, day: 86400 }[interval?.unit] ?? 3600);
}

async function advanceResearchWorldTime(encounter) {
  if (!encounter.researchAdvanceWorldTime) return false;
  try {
    await game.time.advance(encounterIntervalSeconds(encounter.researchInterval));
    return true;
  } catch (error) {
    console.error(`${MODULE_ID} | Could not advance campaign time`, error);
    ui.notifications.error("Foundry could not advance the campaign clock.");
    return false;
  }
}

function skillActorPoints(encounter, actorId) {
  return Math.max(0, Number(encounter?.skillPointsByActor?.[actorId]) || 0);
}

function skillScoreSummary(encounter) {
  if (encounter.skillScoringMode !== "individual") {
    return `The party has ${encounter.skillPoints}${encounter.skillVictoryMode === "goal" ? ` of ${encounter.skillPointGoal}` : ""} Skill Points.`;
  }
  const scores = encounterParticipants(encounter).map((actor) => `${participantDisplayName(encounter, actor)}: ${skillActorPoints(encounter, actor.id)} SP`);
  return scores.length ? scores.join(" — ") : "No individual scores have been recorded.";
}

function folderPartyCharacters() {
  const partyRoot = game.folders.find((folder) => folder.type === "Actor" && folder.name.toLowerCase() === "party");
  if (!partyRoot) return [];
  const folderIds = new Set([partyRoot.id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const folder of game.folders.filter((entry) => entry.type === "Actor")) {
      const parentId = folder.folder?.id ?? folder.folder ?? null;
      if (parentId && folderIds.has(parentId) && !folderIds.has(folder.id)) {
        folderIds.add(folder.id);
        changed = true;
      }
    }
  }
  return game.actors
    .filter((actor) => actor.type === "character" && folderIds.has(actor.folder?.id ?? actor.folder))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function defaultPartyCharacters() {
  const members = game.actors
    .filter((actor) => actor.type === "party")
    .flatMap((party) => Array.from(party.members ?? []))
    .filter((actor) => actor?.type === "character");
  const uniqueMembers = [...new Map(members.map((actor) => [actor.id, actor])).values()];
  return (uniqueMembers.length ? uniqueMembers : folderPartyCharacters())
    .sort((a, b) => a.name.localeCompare(b.name));
}

function allCharacters() {
  return game.actors
    .filter((actor) => actor.type === "character")
    .sort((a, b) => a.name.localeCompare(b.name));
}

function encounterParticipants(encounter) {
  const defaults = defaultPartyCharacters();
  if (!Array.isArray(encounter?.participantIds)) return defaults;
  return encounter.participantIds.map((id) => game.actors.get(id)).filter((actor) => actor?.type === "character");
}

function canUserControlActor(actor, user = game.user) {
  return !!actor?.testUserPermission?.(user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER);
}

function remoteHighlightIntegrationActive() {
  return game.modules.get(REMOTE_HIGHLIGHT_MODULE_ID)?.active
    && game.settings.get(MODULE_ID, SETTINGS.highlightOnActivation);
}

function activeParticipantOwnerIds(encounter) {
  if (!encounter) return [];
  const recipientIds = new Set();
  for (const actor of encounterParticipants(encounter)) {
    for (const user of game.users) {
      if (!user.active || user.isGM || !canUserControlActor(actor, user)) continue;
      recipientIds.add(user.id);
    }
  }
  return [...recipientIds];
}

/**
 * Guide participating players to this module's native canvas control when an
 * encounter begins. Remote Highlight UI does not currently expose an API, so
 * this deliberately limits our optional adapter to its small socket message
 * shape and only runs while that module is active.
 */
function highlightEncounterControlForParticipants(encounter) {
  if (!game.user.isGM || !encounter || !remoteHighlightIntegrationActive()) return;
  for (const playerId of activeParticipantOwnerIds(encounter)) {
    game.socket.emit(REMOTE_HIGHLIGHT_SOCKET, {
      type: "HIGHLIGHT_ELEMENT",
      selector: INFLUENCE_SCENE_CONTROL_SELECTOR,
      playerId
    });
  }
}

function openEncounterForParticipants(encounter) {
  if (!game.user.isGM || !encounter || encounter.status !== "active") return;
  const userIds = activeParticipantOwnerIds(encounter);
  if (!userIds.length) return ui.notifications.warn("No connected player owns a participating PC.");
  game.socket.emit(SOCKET, { action: "open-encounter", encounterId: encounter.id, userIds });
  ui.notifications.info(`Opened the encounter for ${userIds.length} participating player${userIds.length === 1 ? "" : "s"}.`);
}

function encounterViewSelection(encounter) {
  if (!encounter) return { actorId: "", npcId: "", starshipActionId: "", starshipSkillSlug: "", starshipRound: 0 };
  if (game.user.isGM) {
    const visibleNpcs = encounter.npcs.filter((npc) => npc.availability !== "hidden");
    const npcId = visibleNpcs.some((npc) => npc.id === encounter.activeNpcId) ? encounter.activeNpcId : visibleNpcs[0]?.id ?? "";
    return { actorId: encounter.activeActorId ?? "", npcId, starshipActionId: "", starshipSkillSlug: "", starshipRound: 0 };
  }
  const participants = encounterParticipants(encounter);
  const owned = participants.filter((actor) => canUserControlActor(actor));
  const saved = game.settings.get(MODULE_ID, SETTINGS.selections)?.[encounter.id] ?? {};
  const actorId = owned.some((actor) => actor.id === saved.actorId && !encounter.actorsActed?.[actor.id])
    ? saved.actorId
    : owned.find((actor) => actor.id === game.user.character?.id && !encounter.actorsActed?.[actor.id])?.id
      ?? owned.find((actor) => !encounter.actorsActed?.[actor.id])?.id
      ?? (owned.some((actor) => actor.id === saved.actorId) ? saved.actorId : owned[0]?.id ?? "");
  const selectableNpcs = encounter.npcs.filter((npc) => encounter.subsystemType === "chase"
    ? chaseObstacleAvailable(encounter, npc) && chaseObstacleVisible(encounter, npc)
    : npc.availability !== "hidden");
  const savedNpcId = saved.npcIdsByActor?.[actorId] ?? saved.npcId;
  const npcId = encounter.subsystemType === "chase" && !freeChoiceChase(encounter)
    ? encounter.activeNpcId
    : selectableNpcs.some((npc) => npc.id === savedNpcId)
    ? savedNpcId
    : selectableNpcs.some((npc) => npc.id === encounter.activeNpcId) ? encounter.activeNpcId : selectableNpcs[0]?.id ?? "";
  return {
    actorId, npcId,
    starshipActionId: String(saved.starshipActionId ?? ""),
    starshipSkillSlug: String(saved.starshipSkillSlug ?? ""),
    starshipRound: Number(saved.starshipRound) || 0
  };
}

async function setEncounterViewSelection(encounter, changes) {
  const selections = deepClone(game.settings.get(MODULE_ID, SETTINGS.selections) ?? {});
  const current = encounterViewSelection(encounter);
  const saved = selections[encounter.id] ?? {};
  const next = { ...saved, ...current, ...changes };
  if (!game.user.isGM && changes.npcId) {
    const actorId = changes.actorId ?? current.actorId;
    next.npcIdsByActor = { ...(saved.npcIdsByActor ?? {}), [actorId]: changes.npcId };
  }
  selections[encounter.id] = next;
  await game.settings.set(MODULE_ID, SETTINGS.selections, selections);
}

function skillStatistic(actor, slug, label) {
  let statistic = actor?.getStatistic?.(slug) ?? null;
  if (statistic) return statistic;
  const normalized = slug.toLowerCase().replace(/-lore$/, "").replaceAll("-", " ");
  const lore = actor?.itemTypes?.lore?.find((i) => {
    const name = i.name.toLowerCase().replace(/ lore$/, "");
    return name === normalized || i.slug === slug;
  });
  if (lore) return actor.getStatistic?.(lore.slug) ?? lore.system?.mod ?? null;
  return null;
}

function loreItemForSkill(actor, skill) {
  const slug = String(skill.slug ?? "").toLowerCase();
  const normalizedSlug = slug.replace(/-lore$/, "").replaceAll("-", " ");
  const normalizedLabel = String(skill.label ?? "").toLowerCase().replace(/ lore$/, "");
  return actor?.itemTypes?.lore?.find((item) => {
    const itemName = item.name.toLowerCase().replace(/ lore$/, "");
    return item.slug === slug || itemName === normalizedSlug || itemName === normalizedLabel;
  }) ?? null;
}

function isLoreSkill(skill) {
  return !!skill.lore || /(?:^|-)lore$/.test(String(skill.slug ?? "").toLowerCase()) || / lore$/i.test(String(skill.label ?? ""));
}

function isAnyLoreSkill(skill) {
  // A player-proposed statistic has no configured skill object. It is not an
  // Any Lore entry; treat it as an ordinary attempted check instead of
  // dereferencing null while the request is being built.
  return !!skill?.anyLore || /^any\s+lore$/i.test(String(skill?.label ?? "").trim());
}

function esotericLoreState(actor, npc) {
  const configured = { slug: "esoteric-lore", label: "Esoteric Lore", lore: true };
  const skill = actorSkillChoices(actor).find((choice) => choice.slug === configured.slug)
    ?? (skillStatistic(actor, configured.slug, configured.label)?.roll ? configured : null);
  if (!skill || !npc?.esotericLoreRelevant) return null;
  const diverseLore = !!actor.items?.find?.((item) => item.slug === "diverse-lore");
  if (!npc.esotericLoreMonsterHauntCurse && !diverseLore) return null;
  return { ...skill, diverseLore: !npc.esotericLoreMonsterHauntCurse };
}

function availableSkillsForActor(actor, skills, npc = null) {
  const esoteric = esotericLoreState(actor, npc);
  return skills.flatMap((skill) => {
    // "Any Lore" is published shorthand for every trained Lore the acting PC has.
    if (isAnyLoreSkill(skill)) return trainedSkillChoices(actor).filter((choice) => choice.lore)
      .map((choice) => ({ ...skill, anyLore: true, id: `${skill.id}:${choice.slug}`, sourceSkillId: skill.id, slug: choice.slug, label: choice.label, lore: true }));
    if (skill.slug === "esoteric-lore") return esoteric ? [skill] : [];
    return !isLoreSkill(skill) || loreItemForSkill(actor, skill) ? [skill] : [];
  }).map((skill) => skill.slug === "esoteric-lore" ? { ...skill, diverseLore: esoteric?.diverseLore } : skill);
}

function configuredSaveChoice(actor, skill) {
  if (!Object.values(PF2E_SAVE_SLUGS).includes(skill.slug)) return null;
  const statistic = skillStatistic(actor, skill.slug, skill.label);
  if (!statistic?.roll) return null;
  return { slug: skill.slug, label: skill.label, lore: false, rank: Number(statistic.rank) || 0 };
}

function ensureEsotericLoreChecks(encounter, npc) {
  const lists = encounter.subsystemType === "influence" ? [npc.discovery, npc.influence] : [npc.influence];
  for (const list of lists) {
    if (list.some((skill) => skill.slug === "esoteric-lore")) continue;
    const discovery = list === npc.discovery;
    list.push({ id: randomID(), slug: "esoteric-lore", label: "Esoteric Lore", description: "", dc: automaticSkillDC(encounter, { lore: true }), dcModified: false, lore: true, secret: discovery ? false : undefined });
  }
}

function actorSkillChoices(actor) {
  return Object.values(actor?.skills ?? {})
    .filter((statistic) => statistic?.slug && statistic?.label && statistic?.roll)
    .map((statistic) => ({ slug: statistic.slug, label: game.i18n.localize(statistic.label), lore: !!statistic.lore, rank: Number(statistic.rank) || 0 }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function trainedSkillChoices(actor) {
  return actorSkillChoices(actor).filter((skill) => skill.rank >= 1);
}

function perceptionChoice(actor) {
  const perception = skillStatistic(actor, "perception", "Perception");
  if (!perception?.roll) return null;
  return {
    slug: "perception",
    label: game.i18n.localize(perception.label ?? "Perception"),
    lore: false,
    rank: Number(perception.rank ?? actor?.perception?.rank) || 0
  };
}

function trainedSkillChoicesWithPerception(actor) {
  const skills = trainedSkillChoices(actor);
  // Perception is rollable by every PC but lives outside actor.skills in both
  // PF2e and SF2e. Treat it as an explicit exception to trained-only pickers.
  const perception = perceptionChoice(actor);
  if (perception && !skills.some((skill) => skill.slug === perception.slug)) skills.push(perception);
  return skills.sort((a, b) => a.label.localeCompare(b.label));
}

function trainedAttemptSkills(actor, npc) {
  const esoteric = esotericLoreState(actor, npc);
  const skills = trainedSkillChoicesWithPerception(actor);
  return skills
    .filter((skill) => skill.slug !== "esoteric-lore" || !!esoteric)
    .sort((a, b) => a.label.localeCompare(b.label));
}

function knownConfiguredSkills(actor, skills, npc, property, { allowShipGunnery = false } = {}) {
  const trained = new Map(trainedAttemptSkills(actor, npc).map((skill) => [skill.slug, skill]));
  // Chase obstacles can explicitly request a ship-gunnery attack. Ship guns use
  // the PC's base Simple Ranged attack statistic, not a personal weapon Strike.
  const gunnery = allowShipGunnery ? starshipSimpleRangedStatistic(actor) : null;
  if (gunnery) trained.set("attack", { slug: "attack", label: "Ship Gunnery", lore: false, rank: gunnery.rank });
  return availableSkillsForActor(actor, skills, npc)
    .filter((skill) => property === "secret" ? !skill.secret : !!skill[property])
    .flatMap((skill) => {
      const actorSkill = trained.get(skill.slug) ?? configuredSaveChoice(actor, skill);
      return actorSkill ? [{ ...actorSkill, ...skill, rank: actorSkill.rank }] : [];
    });
}

function speculativeAttemptSkills(actor, npc, knownSkills) {
  const known = new Set(knownSkills.map((skill) => skill.slug));
  return trainedAttemptSkills(actor, npc).filter((skill) => !known.has(skill.slug));
}

function concealDiscoveryDC(fact) {
  const text = String(fact ?? "");
  let match = text.match(/^(.+?) DC \d+\.?$/i);
  if (match) return `Secret Discovery Skill — ${match[1]}`;
  match = text.match(/^(.+?) is the lowest non-Lore option at DC \d+\.?$/i);
  if (match) return `Lowest non-Lore DC — ${match[1]}`;
  match = text.match(/^(.+?) is the highest non-Lore option at DC \d+\.?$/i);
  if (match) return `Highest non-Lore DC — ${match[1]}`;
  return text.replace(/\s*\(DC \d+\)(\.)?$/i, "$1");
}

async function chooseLoreSpecialization(category) {
  const examples = LORE_CATEGORIES[category] ?? [];
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    DialogV2.wait({
      window: { title: category.replace(/\s*\*$/, "") }, position: { width: 470 },
      content: `<div class="lore-specialization-picker"><div class="form-group"><label>Search examples</label><input type="search" name="loreSearch" placeholder="Search Lore examples"></div><div class="lore-example-list">${examples.map((example) => `<button type="button" data-lore-example="${esc(example)}">${esc(example)}</button>`).join("")}</div><hr><div class="form-group"><label>Custom Lore</label><input name="customLore" placeholder="Enter a specific subject"></div><p class="hint">“Lore” is added automatically if it is omitted.</p></div>`,
      render: (_event, app) => {
        const html = app.element;
        html.querySelector('[name="loreSearch"]').addEventListener("input", (event) => {
          const query = String(event.currentTarget.value).trim().toLowerCase();
          html.querySelectorAll("[data-lore-example]").forEach((button) => { button.hidden = !button.dataset.loreExample.toLowerCase().includes(query); });
        });
        html.querySelectorAll("[data-lore-example]").forEach((button) => button.addEventListener("click", (event) => { finish(event.currentTarget.dataset.loreExample); app.close(); }));
      },
      buttons: [
        { action: "use", default: true, icon: "fa-solid fa-check", label: "Use Lore", callback: (_event, button) => {
          let value = String(button.form.elements.customLore.value ?? "").trim();
          if (value && !/\bLore$/i.test(value)) value += " Lore";
          finish(value || null);
        } },
        { action: "cancel", label: "Cancel", callback: () => finish(null) }
      ],
      close: () => finish(null)
    });
  });
}

function openGMTools(tracker, encounter) {
  const pointLabel = encounter?.subsystemType === "research" ? "RP"
    : encounter?.subsystemType === "chase" ? "CP"
      : encounter?.subsystemType === "skill" ? "SP"
        : encounter?.subsystemType === "infiltration" ? "AP"
          : "IP";
  const invoke = async (action, dataset = {}) => tracker._action(
    { currentTarget: { dataset: { action, ...dataset } } },
    { dataset: { action, ...dataset } }
  );
  const buttons = [];
  if (encounter?.status === "active") {
    buttons.push(
      { action: "test", icon: "fas fa-flask", label: "Test Player Check", callback: () => invoke("test-player-check") },
      { action: "reset-encounter", icon: "fas fa-arrow-rotate-left", label: "Reset Entire Encounter…", callback: () => invoke("reset-encounter") },
      { action: "undo", icon: "fas fa-rotate-left", label: "Undo Roll", callback: () => invoke("undo") }
    );
    if (encounter.subsystemType !== "starship") buttons.push(
      { action: "subtract", icon: "fas fa-minus", label: `-1 ${pointLabel}`, callback: () => invoke("change-ip", { delta: "-1" }) },
      { action: "add", icon: "fas fa-plus", label: `+1 ${pointLabel}`, callback: () => invoke("change-ip", { delta: "1" }) },
      { action: "set", icon: "fas fa-sliders", label: `Set ${pointLabel}`, callback: () => invoke("adjust") }
    );
    if (encounter.subsystemType === "infiltration") buttons.push(
      { action: "edge", icon: "fas fa-diamond", label: "Spend Edge Point", callback: () => invoke("spend-edge") },
      { action: "resources", icon: "fas fa-sliders", label: "Set AP / Edge", callback: () => invoke("adjust-infiltration-resource") },
      { action: "complication", icon: "fas fa-triangle-exclamation", label: "Trigger Complication", callback: () => invoke("trigger-infiltration-complication") }
    );
  }
  buttons.push({ action: "edit", icon: "fas fa-pen-to-square", label: "Edit Encounter", callback: () => invoke("edit") });
  if (encounter?.subsystemType === "influence" && !influenceRewardsAreVisible(encounter)) buttons.push({ action: "reveal", icon: "fas fa-eye", label: "Reveal Outcomes Now", callback: () => invoke("reveal-influence-rewards") });
  if (encounter?.subsystemType === "chase" && encounter?.chaseOutcome === "victory" && encounter?.victorySplashMode === "manual" && !encounter?.victorySplashShown) buttons.push({ action: "splash", icon: "fas fa-trophy", label: "Show Victory Splash", callback: () => invoke("victory-splash") });
  new DialogV2({
    window: { title: "GM Tools" },
    content: `<p class="hint">Undo Roll removes the latest resolved roll and restores the encounter to exactly the state immediately before it. Use it repeatedly to walk backward through the encounter's rolls. Test Player Check uses the normal request, approval, roll, and chat-card pipeline as the selected PC. Reset Entire Encounter clears all live progress, points, pending checks, discoveries, and the check log while keeping encounter setup.</p>`,
    buttons: [...buttons, { action: "close", label: "Close", default: true }]
  }).render({ force: true });
}

class InfluenceTracker extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "influence-encounter-tracker", classes: [MODULE_ID],
    position: { width: 640, height: "auto" },
    window: { resizable: true },
    actions: Object.fromEntries([
      "manage", "edit", "claim-starship-role", "unclaim-starship-role", "select-starship-action",
      "take-starship-action", "start-starship-round", "next-starship-round", "starship-adjust",
      "declare-starship-outcome", "select-participant", "select-npc", "request", "adjudicate-request",
      "cancel-request", "resolve-request-manually", "reopen-player-roll", "forget-request", "roll-approved-check", "submit-approved-check", "open-for-players", "pause", "resume", "victory-splash", "reveal-influence-rewards",
      "undo", "next-round", "prior", "advance", "pass-obstacle", "adjust", "change-ip", "apply-reward",
      "reset-encounter", "test-player-check", "declare-skill-outcome", "declare-chase-outcome", "declare-infiltration-outcome", "spend-edge", "adjust-infiltration-resource", "trigger-infiltration-complication",
      "end-encounter", "remove-effect", "resolve-pending-discovery", "correct-outcome", "open-gm-tools", "designate-skill-actor", "reveal-next-skill-challenge", "record-ordered-skill-result"
    ].map((action) => [action, function(event, target) { return this._action(event, target); }]))
  };
  static PARTS = { tracker: { template: `modules/${MODULE_ID}/templates/tracker.hbs` } };
  static TABS = { tracker: { initial: "encounter", tabs: [{ id: "encounter", label: "Encounter" }, { id: "log", label: "Check Log" }] } };
  get title() { return Store.get()?.subsystemType === "starship" ? "Starship Encounter" : Store.get()?.subsystemType === "infiltration" ? "Infiltration Encounter" : "Influence Encounter"; }
  _configureRenderOptions(options) {
    super._configureRenderOptions(options);
    options.window = { ...options.window, title: this.title };
  }
  _configureRenderParts(options) {
    const parts = super._configureRenderParts(options);
    parts.tracker = { ...parts.tracker, template: `modules/${MODULE_ID}/templates/${Store.get()?.subsystemType === "starship" ? "starship-tracker" : "tracker"}.hbs` };
    return parts;
  }
  async _prepareContext(options) {
    return { ...await super._prepareContext(options), ...this.encounterContext(), tabs: this._prepareTabs("tracker") };
  }
  encounterContext() {
    const encounter = Store.get();
    if (encounter?.subsystemType === "starship") {
      return starshipTrackerContext(encounter);
    }
    const isResearch = encounter?.subsystemType === "research";
    const isChase = encounter?.subsystemType === "chase";
    const isSkill = encounter?.subsystemType === "skill";
    const isInfiltration = encounter?.subsystemType === "infiltration";
    const orderedSkill = orderedSkillEncounter(encounter);
    const isBeatClock = isChase && encounter?.chaseType === "beat-clock";
    const participants = encounterParticipants(encounter);
    if (encounter && !participants.some((actor) => actor.id === encounter.activeActorId)) encounter.activeActorId = "";
    const selection = encounterViewSelection(encounter);
    const actors = participants.map((actor) => ({ id: actor.id, name: participantDisplayName(encounter, actor), image: participantPortrait(actor), acted: !!encounter?.actorsActed?.[actor.id], skillPoints: isSkill ? skillActorPoints(encounter, actor.id) : 0 }));
    const controlledActors = actors.filter((entry) => game.user.isGM || canUserControlActor(game.actors.get(entry.id)))
      .map((entry) => ({ ...entry, selected: entry.id === selection.actorId }));
    const obscureChaseCourse = isChase && encounter.obscureFutureObstacles && !game.user.isGM;
    const selectedInfiltrationObjective = isInfiltration ? infiltrationActorObjective(encounter, selection.actorId) : null;
    const visibleNpcs = (encounter?.npcs ?? []).filter((npc, index) => npc.availability !== "hidden"
      && (!isChase || chaseObstacleVisible(encounter, npc))
      && (!orderedSkill || game.user.isGM || npc.id === encounter.activeNpcId)
      && (!isInfiltration || game.user.isGM || (selectedInfiltrationObjective && npc.infiltrationObjectiveId === selectedInfiltrationObjective.id && selectedInfiltrationObjective.visibleToPlayers && infiltrationObstacleVisibleToPlayer(encounter, npc, selection.actorId))));
    const activeNpcRecord = visibleNpcs.find((npc) => npc.id === selection.npcId)
      ?? visibleNpcs.find((npc) => npc.id === encounter.activeNpcId)
      ?? visibleNpcs[0]
      ?? null;
    const selectedResearchActor = isResearch ? participants.find((actor) => actor.id === selection.actorId) : null;
    const activeResearchState = isResearch && activeNpcRecord && selection.actorId ? researchActorState(activeNpcRecord, selection.actorId) : null;
    const activeNpc = activeNpcRecord ? { ...activeNpcRecord, name: targetDisplayName(activeNpcRecord), researchActorState: activeResearchState } : isInfiltration ? { id: "", name: selectedInfiltrationObjective?.name || "Infiltration", image: encounter.image, background: selectedInfiltrationObjective?.description || "", influence: [], requirements: "" } : null;
    const thresholdSource = isResearch ? (encounter?.researchThresholds ?? []) : (isChase || isSkill || isInfiltration) ? [] : (activeNpcRecord?.thresholds ?? []);
    const showInfluenceRewards = game.user.isGM || influenceRewardsAreVisible(encounter);
    const tableRequest = !game.user.isGM ? encounter?.pendingChecks?.[0] : null;
    const tableSpotlight = tableRequest ? {
      actorName: participantDisplayName(encounter, game.actors.get(tableRequest.actorId)),
      npcName: targetDisplayName(encounter.npcs.find((npc) => npc.id === tableRequest.npcId))
    } : null;
    const individualSkillScoring = isSkill && encounter.skillScoringMode === "individual";
    const goalBasedSkillEncounter = isSkill && encounter.skillVictoryMode === "goal";
    const currentPoints = isResearch ? Number(encounter?.researchPoints) : isSkill ? (individualSkillScoring ? skillActorPoints(encounter, selection.actorId) : Number(encounter?.skillPoints)) : Number(activeNpcRecord?.points);
    const thresholds = (showInfluenceRewards ? thresholdSource : []).map((threshold) => ({
      ...threshold,
      unlocked: currentPoints >= threshold.points,
      boons: threshold.boons.filter((boon) => game.user.isGM || boon.playerVisible)
    }));
    const knownDiscoveries = (encounter?.discoveries?.[game.user.id]?.npcs?.[activeNpc?.id]?.facts ?? []).map(concealDiscoveryDC);
    const selectedActor = participants.find((actor) => actor.id === selection.actorId) ?? null;
    const manualMode = !game.user.isGM && manualEncounterMode(encounter);
    const manualInfluence = manualMode && encounter?.subsystemType === "influence";
    const playerDescription = String(encounter?.playerDescription || (isChase ? encounter?.chaseDescription : isSkill ? encounter?.skillDescription : "") || "").trim();
    const playerSingleInfluence = !game.user.isGM && encounter?.subsystemType === "influence" && visibleNpcs.length === 1;
    const showParticipantRoster = !playerSingleInfluence;
    const showParticipantSelector = game.user.isGM
      ? !!controlledActors.length
      : controlledActors.length > 1;
    const showTargetSelector = !playerSingleInfluence;
    const showNoControlledActors = !controlledActors.length;
    const knownInfluenceSkills = manualInfluence && selectedActor && activeNpcRecord
      ? knownConfiguredSkills(selectedActor, activeNpcRecord.influence, activeNpcRecord, "known").map((skill) => skill.label)
      : [];
    const pendingByLog = new Map((encounter?.pendingDiscoveries ?? []).map((pending) => [pending.logEntryId, pending]));
    const checkLog = [...(encounter?.checkLog ?? [])].reverse().map((entry) => ({ ...entry,
      typeLabel: entry.type === "research" ? "Research" : entry.type === "chase" ? "Chase" : entry.type === "infiltration" ? "Infiltration" : entry.type === "skill" ? "Skill" : entry.type === "discovery" ? "Discovery" : "Influence",
      pendingDiscovery: pendingByLog.get(entry.id),
      canCorrectOutcome: game.user.isGM && entry.correctionSnapshotId === [...(encounter.history ?? [])].findLast(isCheckSnapshot)?.id,
      details: !showInfluenceRewards && entry.type === "influence" ? [] : entry.type === "discovery" ? (entry.details ?? []).map(concealDiscoveryDC) : (entry.details ?? []),
      displayOutcome: !game.user.isGM && (entry.type === "discovery" || entry.outcome.includes("Invalid Influence Skill"))
        ? (entry.outcome.includes("Invalid") ? "Failure" : entry.outcome.startsWith("Critical Success") ? "Critical Success" : entry.outcome.startsWith("Success") ? "Success" : "Failure")
        : entry.outcome
    }));
    const npcs = visibleNpcs.map((npc) => ({ ...npc, chaseComplete: isChase && chaseObstacleComplete(npc), chaseDisabled: isChase && !chaseObstacleAvailable(encounter, npc), name: targetDisplayName(npc), active: npc.id === activeNpc?.id,
      thumbnail: carouselRecordBackdropSource(encounter, npc) || npc.image || encounter.image,
      researchActorState: isResearch && selection.actorId ? researchActorState(npc, selection.actorId) : null,
      subjectHere: isChase && !isBeatClock && !obscureChaseCourse && encounter.npcs.indexOf(npc) === encounter.opponentPosition, showPoints: game.user.isGM || encounter.publicPoints }));
    const subjectRole = String(encounter?.chaseSubject?.label || "Subject").trim();
    const subjectIsPursuer = encounter?.chaseType === "run-away" || /pursuer/i.test(subjectRole);
    const chaseSubjectStatus = !isBeatClock && obscureChaseCourse ? `The ${subjectRole} is ${subjectIsPursuer ? "behind you" : "ahead of you"}.` : "";
    const standardDc = levelBasedDC(encounter?.level ?? 0);
    const visibleChecks = (activeNpcRecord?.influence ?? []).map((skill) => {
      let dcText = "";
      if (game.user.isGM || encounter.dcVisibility === "exact") dcText = `DC ${skill.dc}`;
      else if (encounter.dcVisibility === "relative") {
        const difference = Number(skill.dc) - standardDc;
        dcText = difference <= -5 ? "Incredibly Easy" : difference <= -2 ? "Easy" : difference >= 10 ? "Incredibly Hard" : difference >= 5 ? "Very Hard" : difference >= 2 ? "Hard" : "Standard";
      }
      return { ...skill, dcText };
    });
    const overcomeChecks = (isChase || isSkill || isInfiltration) ? visibleChecks : [];
    const researchChecks = isResearch && (game.user.isGM || encounter.showResearchSkills) ? visibleChecks : [];
    const sourceAvailable = orderedSkill
      ? skillChallengeCanAct(encounter, activeNpcRecord, selection.actorId)
      : isChase
      ? chaseObstacleAvailable(encounter, activeNpcRecord)
      : isInfiltration
        ? !!activeNpcRecord && !infiltrationObstacleComplete(activeNpcRecord, selection.actorId) && !activeNpcRecord.infiltrationNarrativeOnly && (!activeNpcRecord.infiltrationAssignedActorId || activeNpcRecord.infiltrationAssignedActorId === selection.actorId)
        : !isResearch || researchSourceAvailableForActor(activeNpcRecord, selection.actorId);
    const canAct = !manualMode && !!encounter && encounter.status === "active" && !encounter.chaseOutcome && !encounter.skillOutcome && !encounter?.infiltration?.outcome && !!selection.actorId && sourceAvailable;
    const playerTurnStatus = !selectedActor
      ? "Choose a participating PC to act."
      : manualMode
        ? "Roll at the table; your GM records the outcome."
        : canAct
          ? "Choose a check when you are ready."
          : encounter?.status === "paused"
            ? "This encounter is paused."
            : encounter?.actorsActed?.[selectedActor.id]
              ? "You have already acted this round."
              : orderedSkill && activeNpcRecord?.completionMode === "designated-success" && !activeNpcRecord?.designatedActorId
                ? "The GM is choosing the PC for this challenge."
                : sourceAvailable
                ? "Waiting for the GM to advance the encounter."
                : "This target is not currently available.";
    const infiltrationObjectiveView = selectedInfiltrationObjective ? { ...selectedInfiltrationObjective, name: selectedInfiltrationObjective.name, obstacleCount: infiltrationObstacles(encounter, selectedInfiltrationObjective.id).length } : null;
    const edgePoints = isInfiltration ? { party: Number(encounter.infiltration.edgePoints.party) || 0, personal: Math.max(0, Number(encounter.infiltration.edgePoints.byActor?.[selection.actorId]) || 0) } : null;
    const orderedChallenge = orderedSkill ? activeNpcRecord : null;
    const orderedSkillStatus = orderedChallenge ? orderedSkillChallengeStatus(encounter, orderedChallenge) : "";
    const canRevealNextSkillChallenge = game.user.isGM && orderedSkill && encounter?.status === "active" && !encounter?.skillOutcome && skillChallengeReady(encounter, orderedChallenge) && !(encounter?.pendingChecks?.length);
    const headerImage = isChase ? encounter.image : activeNpc?.image || encounter.image;
    const headerImageAlt = isChase ? encounter.name : activeNpc?.name || encounter.name;
    return { encounter, activeNpc, headerImage, headerImageAlt, actors, controlledActors, npcs, thresholds, knownDiscoveries, knownInfluenceSkills, manualMode, manualInfluence, playerSingleInfluence, playerDescription, showParticipantRoster, showParticipantSelector, showTargetSelector, showNoControlledActors, selectedActorName: selectedActor ? participantDisplayName(encounter, selectedActor) : "", checkLog, overcomeChecks, researchChecks, isResearch, isChase, isSkill, isInfiltration, isBeatClock, individualSkillScoring, goalBasedSkillEncounter, obscureChaseCourse, chaseSubjectStatus, tableSpotlight, infiltrationObjective: infiltrationObjectiveView, infiltration: encounter?.infiltration, edgePoints, orderedSkill, orderedChallenge, orderedSkillStatus, canRevealNextSkillChallenge,
      researchActorLabel: selectedResearchActor ? participantDisplayName(encounter, selectedResearchActor) : "Selected PC",
      pointLabel: isResearch ? "RP" : isChase ? "CP" : isSkill ? "SP" : isInfiltration ? "IP" : "IP", targetLabel: isResearch ? "Research Sources" : isChase ? "Chase Course" : isSkill ? "Skill Challenges" : isInfiltration ? "Infiltration Obstacles" : "Influence Targets",
      actionLabel: isResearch ? "Research" : (isChase || isSkill || isInfiltration) ? "Make a Check" : "Influence", currentPoints,
      pendingChecks: game.user.isGM ? (encounter?.pendingChecks ?? []).map((request, index) => {
        const queuedActor = game.actors.get(request.actorId);
        const queuedNpc = encounter.npcs.find((npc) => npc.id === request.npcId);
        const skillList = request.type === "discovery" ? queuedNpc?.discovery : queuedNpc?.influence;
        const queuedSkill = skillList?.find((skill) => skill.id === request.skillId || skill.slug === request.skillSlug);
        return pendingCheckDisplay(request, index, {
          actorName: queuedActor ? participantDisplayName(encounter, queuedActor) : "Missing PC",
          npcName: queuedNpc ? targetDisplayName(queuedNpc) : "Missing target",
          skillLabel: request.approval?.skill?.label ?? queuedSkill?.label ?? request.skillLabel ?? "Missing skill"
        });
      }) : [],
      playerRollChecks: manualMode ? [] : playerRollChecks(encounter),
      isGM: game.user.isGM, showPoints: game.user.isGM || encounter?.publicPoints, noEncounter: !encounter, isPaused: encounter?.status === "paused",
      canOpenForPlayers: game.user.isGM && encounter?.status === "active",
      canAct, playerTurnStatus,
      canPause: game.user.isGM && encounter?.status === "active", canResume: game.user.isGM && encounter?.status === "paused",
      canRevealInfluenceRewards: game.user.isGM && encounter?.subsystemType === "influence" && ["active", "paused"].includes(encounter.status) && !influenceRewardsAreVisible(encounter),
      canTriggerVictorySplash: game.user.isGM && isChase && encounter?.chaseOutcome === "victory" && encounter?.victorySplashMode === "manual",
      canDeclareSkillOutcome: game.user.isGM && isSkill && !orderedSkill && encounter?.skillVictoryMode === "gm" && encounter?.status === "active" && !encounter?.skillOutcome,
      canDeclareChaseOutcome: game.user.isGM && isChase && encounter?.status === "active" && !encounter?.chaseOutcome,
      canDeclareInfiltrationOutcome: game.user.isGM && isInfiltration && encounter?.status === "active" && !encounter?.infiltration?.outcome,
      canPrior: !isResearch && !isChase && !isSkill && !isInfiltration && encounter?.status === "active" && (encounter?.currentPhase ?? 1) > 1,
      canNext: !isResearch && !isChase && !isSkill && !isInfiltration && encounter?.status === "active" && (encounter?.currentPhase ?? 1) < (encounter?.phases ?? 1),
      canNextRound: (isResearch || isChase || isSkill || isInfiltration) && encounter?.status === "active" && !encounter?.chaseOutcome && !encounter?.skillOutcome && !encounter?.infiltration?.outcome && !(orderedSkill && skillChallengeReady(encounter, orderedChallenge)) && !(isSkill && !orderedSkill && encounter.skillVictoryMode === "gm" && encounter.roundLimit && encounter.currentRound >= encounter.roundLimit),
      roundActionLabel: isResearch ? "Next Research Interval" : isSkill && encounter?.skillVictoryMode === "goal" && encounter?.roundLimit && encounter.currentRound >= encounter.roundLimit ? "Finish Final Round" : isBeatClock && encounter?.roundLimit && encounter.currentRound >= encounter.roundLimit ? "Finish Final Round" : "Next Round" };
  }
  _onRender(context, options) {
    super._onRender(context, options);
    this.element.querySelectorAll("[data-starship-skill]").forEach((input) => input.addEventListener("change", (event) => {
      const encounter = Store.get();
      if (encounter?.subsystemType !== "starship") return;
      setStarshipActionSelection(encounter, encounterViewSelection(encounter).actorId, event.currentTarget.dataset.activityId, event.currentTarget.value);
    }));
    this.element.querySelectorAll("[data-starship-proposal]").forEach((input) => input.addEventListener("change", (event) => {
      const encounter = Store.get();
      if (encounter?.subsystemType !== "starship" || !event.currentTarget.value) return;
      setStarshipActionSelection(encounter, encounterViewSelection(encounter).actorId, event.currentTarget.dataset.activityId, event.currentTarget.value, { proposed: true });
    }));
  }
  async _action(event, target = event.currentTarget) {
    const action = target.dataset.action;
    const encounter = Store.get();
    if (action === "manage") return new EncounterManager().render({ force: true });
    if (action === "edit") {
      if (!encounter || !game.user.isGM) return;
      return new EncounterEditor(encounter).render({ force: true });
    }
    if (!encounter) return;
    if (action === "open-gm-tools") {
      if (!game.user.isGM) return;
      return openGMTools(this, encounter);
    }
    if (action === "undo") return undoLastResolvedRoll(encounter);
    if (action === "roll-approved-check") return rollApprovedPlayerCheck(encounter.id, target.dataset.id);
    if (action === "submit-approved-check") return submitApprovedPlayerCheck(encounter.id, target.dataset.id);
    if (encounter.subsystemType === "starship") {
      if (action === "test-player-check") return openGMTestPlayerCheck(encounter);
      if (action === "reset-encounter") return resetActiveEncounter(encounter.id);
      if (action === "claim-starship-role") {
        const actorId = encounterViewSelection(encounter).actorId;
        return requestStarshipRole(encounter, actorId, target.dataset.roleId);
      }
      if (action === "unclaim-starship-role") {
        const actorId = encounterViewSelection(encounter).actorId;
        return requestStarshipRole(encounter, actorId, target.dataset.roleId, { unclaim: true });
      }
      if (action === "select-starship-action") {
        const actorId = encounterViewSelection(encounter).actorId;
        return setStarshipActionSelection(encounter, actorId, target.dataset.activityId);
      }
      if (action === "take-starship-action") {
        const actorId = encounterViewSelection(encounter).actorId;
        return manualEncounterMode(encounter)
          ? recordManualStarshipAction(encounter, actorId)
          : requestStarshipCheck(encounter, actorId);
      }
      if (action === "start-starship-round") return startStarshipRound(encounter.id);
      if (action === "next-starship-round") return nextStarshipRound(encounter.id);
      if (action === "starship-adjust") return adjustStarshipValue(encounter.id, target.dataset.path, Number(target.dataset.delta));
      if (action === "declare-starship-outcome") return declareStarshipOutcome(encounter.id, target.dataset.outcome);
    }
    if (action === "select-participant") {
      const actorId = target.dataset.actorId;
      const actor = game.actors.get(actorId);
      if (!game.user.isGM && !canUserControlActor(actor)) return ui.notifications.warn(`You do not own ${actor?.name ?? "that character"}.`);
      if (game.user.isGM) {
        encounter.activeActorId = actorId;
        await Store.save(encounter);
        this.render({ force: true });
      } else {
        await setEncounterViewSelection(encounter, { actorId });
        this.render({ force: false });
        renderInfluenceSidebar();
        renderCinematicHud();
      }
      return;
    }
    if (action === "select-npc") {
      const npcId = target.dataset.npcId;
      const npc = encounter.npcs.find((entry) => entry.id === npcId);
      if (encounter.subsystemType === "chase" && (!chaseObstacleAvailable(encounter, npc) || !chaseObstacleVisible(encounter, npc))) return ui.notifications.info("That chase obstacle is not available.");
      if (orderedSkillEncounter(encounter) && npcId !== encounter.activeNpcId) return ui.notifications.info("Reveal the next challenge after the current one is complete.");
      if (game.user.isGM) {
        encounter.activeNpcId = npcId;
        await Store.save(encounter);
      } else {
        await setEncounterViewSelection(encounter, { npcId });
        this.render({ force: false });
        renderInfluenceSidebar();
        renderCinematicHud();
      }
      return this.render({ force: false });
    }
    if (action === "request") {
      const selection = encounterViewSelection(encounter);
      return requestCheck(encounter, target.dataset.type, selection.actorId, selection.npcId);
    }
    if (!game.user.isGM) return ui.notifications.warn(game.i18n.localize("INFLUENCE.GMOnly"));
    if (action === "designate-skill-actor") {
      const challenge = encounter.npcs.find((entry) => entry.id === encounter.activeNpcId);
      const actor = game.actors.get(target.dataset.actorId);
      if (!orderedSkillEncounter(encounter) || !challenge || skillChallengeCompletionMode(challenge) !== "designated-success" || !actor || !encounterParticipants(encounter).some((entry) => entry.id === actor.id)) return;
      if (challenge.designatedActorId && challenge.designatedActorId !== actor.id) return ui.notifications.warn("That challenge already has a designated PC.");
      snapshot(encounter, `Designate ${participantDisplayName(encounter, actor)} for ${targetDisplayName(challenge)}`);
      challenge.designatedActorId = actor.id;
      encounter.activeActorId = actor.id;
      await Store.save(encounter);
      game.socket.emit(SOCKET, { action: "refresh" });
      return this.render({ force: true });
    }
    if (action === "record-ordered-skill-result") {
      const challenge = encounter.npcs.find((entry) => entry.id === encounter.activeNpcId);
      const actor = game.actors.get(encounter.activeActorId);
      const degree = Number(target.dataset.degree);
      if (!orderedSkillEncounter(encounter) || !manualEncounterMode(encounter) || !challenge || !actor || ![1, 2, 3].includes(degree) || !skillChallengeCanAct(encounter, challenge, actor.id)) return ui.notifications.warn("Choose an eligible PC and record a valid result for the current challenge.");
      snapshot(encounter, `${participantDisplayName(encounter, actor)}: ${targetDisplayName(challenge)} (manual)`);
      const progress = recordOrderedSkillOutcome(encounter, challenge, actor.id, degree);
      encounter.actorsActed[actor.id] = true;
      encounter.checkLog.push({ id: randomID(), actorId: actor.id, actorName: participantDisplayName(encounter, actor), npcId: challenge.id, npcName: targetDisplayName(challenge), type: "skill", skillLabel: "Manual", outcome: degree >= 2 ? "Success" : "Failure", phase: encounter.currentRound, timestamp: Date.now(), detailLabel: "Ordered Challenge", details: [progress.succeeded ? "Challenge success recorded." : `Failure ${progress.failures} recorded.${challenge.failureConsequence ? ` ${challenge.failureConsequence}` : ""}`] });
      await Store.save(encounter);
      game.socket.emit(SOCKET, { action: "refresh" });
      return this.render({ force: true });
    }
    if (action === "reveal-next-skill-challenge") {
      const challenge = encounter.npcs.find((entry) => entry.id === encounter.activeNpcId);
      if (!orderedSkillEncounter(encounter) || !challenge || !skillChallengeReady(encounter, challenge) || encounter.pendingChecks.length) return ui.notifications.warn("Resolve pending checks and complete the current challenge first.");
      snapshot(encounter, `Reveal next skill challenge after ${targetDisplayName(challenge)}`);
      challenge.completed = true;
      const index = encounter.npcs.findIndex((entry) => entry.id === challenge.id);
      const next = encounter.npcs.slice(index + 1).find((entry) => !entry.completed);
      if (next) {
        encounter.activeNpcId = next.id;
        encounter.actorsActed = {};
      } else {
        encounter.skillOutcome = "victory";
        await ChatMessage.create({ content: `<div class="influence-chat influence-result influence-reward"><strong>Skill Encounter Won</strong><p>${esc(encounter.victoryText || "The party completed every challenge.")}</p></div>`, style: CONST.CHAT_MESSAGE_STYLES.OOC, flags: { [MODULE_ID]: { messageKind: "result" } } });
      }
      await Store.save(encounter);
      game.socket.emit(SOCKET, { action: "refresh" });
      return this.render({ force: true });
    }
    let announceInfluenceRewardsAfterSave = false;
    if (action === "adjudicate-request") {
      const request = encounter.pendingChecks.find((entry) => entry.id === target.dataset.id);
      return request ? adjudicate(request) : ui.notifications.warn("That queued check is no longer available.");
    }
    if (action === "resolve-request-manually") return resolveCheckManually(encounter.id, target.dataset.id);
    if (action === "correct-outcome") return correctResolvedOutcome(encounter.id, target.dataset.id);
    if (action === "reopen-player-roll") return reopenPlayerRoll(encounter.id, target.dataset.id);
    if (action === "forget-request") return forgetPendingCheck(encounter.id, target.dataset.id);
    if (action === "cancel-request") return cancelPendingCheck(encounter.id, target.dataset.id, "The GM canceled this check request.");
    if (action === "open-for-players") return openEncounterForParticipants(encounter);
    if (action === "test-player-check") return openGMTestPlayerCheck(encounter);
    if (action === "reset-encounter") return resetActiveEncounter(encounter.id);
    if (action === "spend-edge") return spendInfiltrationEdgePoint(encounter.id);
    if (action === "adjust-infiltration-resource") return adjustInfiltrationResource(encounter.id);
    if (action === "trigger-infiltration-complication") {
      snapshot(encounter, "Trigger Infiltration Complication");
      await triggerInfiltrationComplications(encounter, { manual: true });
      await Store.save(encounter);
      game.socket.emit(SOCKET, { action: "refresh" });
      return this.render({ force: true });
    }
    if (action === "pause") return pauseEncounter(encounter.id);
    if (action === "resume") return resumeEncounter(encounter.id);
    if (action === "victory-splash") return triggerVictorySplash(encounter);
    if (action === "reveal-influence-rewards") {
      if (encounter.subsystemType !== "influence" || influenceRewardsAreVisible(encounter)) return;
      if (!await foundry.applications.api.DialogV2.confirm({ window: { title: "Reveal Influence Outcomes" }, content: "<p>Reveal all earned Influence outcomes to players now? This cannot be hidden again for players.</p>" })) return;
      snapshot(encounter, "Reveal Influence Outcomes");
      encounter.influenceRewardsManuallyRevealed = true;
      announceInfluenceRewardsAfterSave = true;
    } else if (action === "next-round") {
      if (encounter.subsystemType === "research") {
        if (encounter.pendingChecks.length) return ui.notifications.warn("Resolve or cancel pending checks before ending the Research interval.");
        snapshot(encounter, "Finish Research interval");
        encounter.currentRound += 1;
        encounter.actorsActed = {};
        const timeAdvanced = await advanceResearchWorldTime(encounter);
        const duration = `${encounter.researchInterval.value} ${encounter.researchInterval.unit}${Number(encounter.researchInterval.value) === 1 ? "" : "s"}`;
        await ChatMessage.create({
          content: `<div class="influence-chat influence-result"><strong>Research Interval ${encounter.currentRound}</strong><p>A new ${esc(duration)} research interval begins.${timeAdvanced ? ` Campaign time advances ${esc(duration)}.` : ""}</p></div>`,
          style: CONST.CHAT_MESSAGE_STYLES.OOC,
          flags: { [MODULE_ID]: { messageKind: "result" } }
        });
      } else if (encounter.subsystemType === "skill") {
        if (encounter.pendingChecks.length) return ui.notifications.warn("Resolve or cancel pending checks before ending the round.");
        snapshot(encounter, "Finish skill encounter round");
        if (orderedSkillEncounter(encounter)) {
          encounter.currentRound += 1;
          encounter.actorsActed = {};
          const challenge = encounter.npcs.find((entry) => entry.id === encounter.activeNpcId);
          await ChatMessage.create({ content: `<div class="influence-chat influence-result"><strong>Round ${encounter.currentRound}</strong><p>${esc(orderedSkillChallengeStatus(encounter, challenge))}</p></div>`, style: CONST.CHAT_MESSAGE_STYLES.OOC, flags: { [MODULE_ID]: { messageKind: "result" } } });
        } else if (encounter.skillVictoryMode === "goal" && encounter.roundLimit && encounter.currentRound >= encounter.roundLimit) {
          const leadingScore = Math.max(0, ...Object.values(encounter.skillPointsByActor).map(Number));
          const goalReached = encounter.skillScoringMode === "individual" ? leadingScore >= encounter.skillPointGoal : encounter.skillPoints >= encounter.skillPointGoal;
          encounter.skillOutcome = goalReached ? "victory" : "failure";
          if (goalReached && encounter.skillScoringMode === "individual") {
            encounter.skillWinnerActorId = Object.entries(encounter.skillPointsByActor).find(([, score]) => Number(score) >= encounter.skillPointGoal)?.[0] ?? "";
          }
          await ChatMessage.create({
            content: `<div class="influence-chat influence-result ${encounter.skillOutcome === "victory" ? "influence-reward" : "influence-reward-lost"}"><strong>${encounter.skillOutcome === "victory" ? "Skill Encounter Won" : "Skill Encounter Failed"}</strong><p>${esc(encounter.skillOutcome === "victory" ? (encounter.victoryText || "The party achieved its goal!") : (encounter.failureText || "The party ran out of time."))}</p></div>`,
            style: CONST.CHAT_MESSAGE_STYLES.OOC,
            flags: { [MODULE_ID]: { messageKind: "result" } }
          });
        } else {
          encounter.currentRound += 1;
          encounter.actorsActed = {};
          await ChatMessage.create({ content: `<div class="influence-chat influence-result"><strong>Round ${encounter.currentRound}</strong><p>${esc(skillScoreSummary(encounter))}</p></div>`, style: CONST.CHAT_MESSAGE_STYLES.OOC, flags: { [MODULE_ID]: { messageKind: "result" } } });
        }
      } else if (encounter.subsystemType === "infiltration") {
        if (encounter.pendingChecks.length) return ui.notifications.warn("Resolve or cancel pending checks before ending the round.");
        snapshot(encounter, "Finish infiltration round");
        const infiltration = encounter.infiltration;
        const gainedAwareness = Math.max(0, Number(infiltration.awareness.endRoundIncrease) || 0);
        const previousAwareness = infiltration.awareness.points;
        infiltration.awareness.points = Math.min(infiltration.awareness.uncapped ? Infinity : infiltration.awareness.maximum, infiltration.awareness.points + gainedAwareness);
        encounter.currentRound += 1;
        encounter.actorsActed = {};
        const triggered = infiltration.awareness.thresholds.filter((threshold) => !threshold.triggered && infiltration.awareness.points >= threshold.points);
        triggered.forEach((threshold) => { threshold.triggered = true; });
        await triggerInfiltrationComplications(encounter, { awareness: true, previousAwareness });
        if (infiltration.advanceWorldTime) {
          try { await game.time.advance(infiltration.roundDurationMinutes * 60); }
          catch (error) { console.error(`${MODULE_ID} | Could not advance campaign time`, error); ui.notifications.error("Foundry could not advance the campaign clock."); }
        }
        await ChatMessage.create({
          content: `<div class="influence-chat influence-result"><strong>Infiltration Round ${encounter.currentRound}</strong><p>${gainedAwareness ? `Awareness increases by ${gainedAwareness} AP. ` : ""}${infiltration.advanceWorldTime ? `Campaign time advances ${infiltration.roundDurationMinutes} minutes. ` : ""}${triggered.map((threshold) => `Awareness threshold reached: ${threshold.label}.`).join(" ") || ""}</p></div>`,
          style: CONST.CHAT_MESSAGE_STYLES.OOC,
          flags: { [MODULE_ID]: { messageKind: "result" } }
        });
      } else {
      if (encounter.pendingChecks.length) return ui.notifications.warn("Resolve or cancel pending checks before ending the round.");
      snapshot(encounter, "Next chase round");
      if (encounter.chaseType === "beat-clock") {
        if (encounter.roundLimit && encounter.currentRound >= encounter.roundLimit) {
          encounter.chaseOutcome = "failure";
          await ChatMessage.create({
            content: `<div class="influence-chat influence-result influence-reward-lost"><strong>Time Expired</strong><p>${esc(chaseFailureMessage(encounter))}</p></div>`,
            style: CONST.CHAT_MESSAGE_STYLES.OOC,
            flags: { [MODULE_ID]: { messageKind: "result" } }
          });
        } else {
          encounter.currentRound += 1;
          encounter.actorsActed = {};
          const remaining = Math.max(0, encounter.roundLimit - encounter.currentRound + 1);
          await ChatMessage.create({
            content: `<div class="influence-chat influence-result"><strong>Round ${encounter.currentRound}</strong><p>${remaining} round${remaining === 1 ? "" : "s"} remain.</p></div>`,
            style: CONST.CHAT_MESSAGE_STYLES.OOC,
            flags: { [MODULE_ID]: { messageKind: "result" } }
          });
        }
      } else {
      encounter.currentRound += 1;
      encounter.opponentPosition += encounter.opponentPace;
      encounter.actorsActed = {};
      const subjectName = String(encounter.chaseSubject?.nickname ?? "").trim() || encounter.chaseSubject?.name || "The chase subject";
      const subjectRole = String(encounter.chaseSubject?.label || "Subject").trim();
      const subjectIsPursuer = encounter.chaseType === "run-away" || /pursuer/i.test(subjectRole);
      const destination = encounter.npcs[encounter.opponentPosition];
      const movementMessage = encounter.obscureFutureObstacles
        ? `The ${subjectRole} is ${subjectIsPursuer ? "catching up" : "getting further ahead"}.`
        : `${subjectRole} acts ${encounter.subjectTurnOrder === "after" ? "after" : "before"} the party and moves ${encounter.opponentPace} obstacle${encounter.opponentPace === 1 ? "" : "s"}${destination ? ` to ${targetDisplayName(destination)}` : " toward the end of the chase"}.`;
      await ChatMessage.create({
        content: `<div class="influence-chat influence-result"><strong>${encounter.obscureFutureObstacles ? "Chase Update" : `${esc(subjectName)} Advances`}</strong><p>${esc(movementMessage)}</p></div>`,
        style: CONST.CHAT_MESSAGE_STYLES.OOC
      });
      if (encounter.roundLimit && encounter.currentRound > encounter.roundLimit) ui.notifications.warn("The chase has reached its configured round limit.");
      if (encounter.opponentPosition >= encounter.npcs.length) {
        encounter.chaseOutcome = "failure";
        await ChatMessage.create({ content: `<div class="influence-chat influence-result influence-reward-lost"><strong>Chase Lost</strong><p>${esc(chaseFailureMessage(encounter))}</p></div>`, style: CONST.CHAT_MESSAGE_STYLES.OOC, flags: { [MODULE_ID]: { messageKind: "result" } } });
      }
      }
      }
    } else if (action === "pass-obstacle") {
      const npc = encounter.npcs.find((entry) => entry.id === encounter.activeNpcId);
      if (!npc) return;
      if (!encounter.activeActorId) return ui.notifications.warn("Choose the PC who is passing or unable to act.");
      snapshot(encounter, `Pass: ${targetDisplayName(npc)}`);
      npc.points = Math.max(0, Number(npc.points) - 1);
      encounter.actorsActed[encounter.activeActorId] = true;
    } else if (action === "declare-chase-outcome") {
      if (encounter.subsystemType !== "chase" || encounter.chaseOutcome) return;
      if (encounter.pendingChecks.length) return ui.notifications.warn("Resolve or cancel pending checks before declaring the outcome.");
      const outcome = target.dataset.outcome;
      if (!["victory", "failure"].includes(outcome)) return;
      snapshot(encounter, `Declare chase ${outcome}`);
      encounter.chaseOutcome = outcome;
      const fallback = outcome === "victory" ? chaseVictoryMessage(encounter) : chaseFailureMessage(encounter);
      await ChatMessage.create({
        content: `<div class="influence-chat influence-result ${outcome === "victory" ? "influence-reward" : "influence-reward-lost"}"><strong>${outcome === "victory" ? "Chase Won" : "Chase Lost"}</strong><p>${esc(outcome === "victory" ? (encounter.victoryText || fallback) : (encounter.failureText || fallback))}</p></div>`,
        style: CONST.CHAT_MESSAGE_STYLES.OOC,
        flags: { [MODULE_ID]: { messageKind: "result" } }
      });
    } else if (action === "declare-infiltration-outcome") {
      if (encounter.subsystemType !== "infiltration" || encounter.infiltration?.outcome) return;
      if (encounter.pendingChecks.length) return ui.notifications.warn("Resolve or cancel pending checks before declaring the outcome.");
      const outcome = target.dataset.outcome;
      if (!["success", "failure"].includes(outcome)) return;
      snapshot(encounter, `Declare infiltration ${outcome}`);
      encounter.infiltration.outcome = outcome;
      await ChatMessage.create({
        content: `<div class="influence-chat influence-result ${outcome === "success" ? "influence-reward" : "influence-reward-lost"}"><strong>${outcome === "success" ? "Infiltration Complete" : "Infiltration Failed"}</strong><p>${esc(encounter.infiltration.outcomeText || (outcome === "success" ? "The GM declared the infiltration successful." : "The GM declared the infiltration unsuccessful."))}</p></div>`,
        style: CONST.CHAT_MESSAGE_STYLES.OOC,
        flags: { [MODULE_ID]: { messageKind: "result" } }
      });
    } else if (action === "advance") {
      snapshot(encounter, action);
      encounter.phaseActions ??= {};
      encounter.phaseActions[encounter.currentPhase] = deepClone(encounter.actorsActed);
      encounter.currentPhase = Math.min(encounter.phases, encounter.currentPhase + 1);
      encounter.actorsActed = deepClone(encounter.phaseActions[encounter.currentPhase] ?? {});
    } else if (action === "prior") {
      snapshot(encounter, action);
      encounter.phaseActions ??= {};
      encounter.phaseActions[encounter.currentPhase] = deepClone(encounter.actorsActed);
      encounter.currentPhase = Math.max(1, encounter.currentPhase - 1);
      encounter.actorsActed = deepClone(encounter.phaseActions[encounter.currentPhase] ?? {});
    } else if (action === "adjust") {
      const npc = encounter.npcs.find((entry) => entry.id === encounter.activeNpcId);
      const research = encounter.subsystemType === "research";
      const chase = encounter.subsystemType === "chase";
      const skillEncounter = encounter.subsystemType === "skill";
      const infiltration = encounter.subsystemType === "infiltration";
      const selectedActorId = encounterViewSelection(encounter).actorId;
      const individualSkill = skillEncounter && encounter.skillScoringMode === "individual";
      const individualInfiltration = infiltration && npc?.infiltrationScope === "individual";
      if ((individualSkill || individualInfiltration) && !selectedActorId) return ui.notifications.warn("Choose a participating PC before adjusting an individual score.");
      const current = research ? encounter.researchPoints : individualSkill ? skillActorPoints(encounter, selectedActorId) : skillEncounter ? encounter.skillPoints : individualInfiltration ? infiltrationProgress(npc, selectedActorId) : npc?.points;
      const label = research ? "Adjust Research Points" : individualSkill ? `Adjust Skill Points: ${participantDisplayName(encounter, game.actors.get(selectedActorId))}` : skillEncounter ? "Adjust Skill Points" : infiltration ? `Adjust Infiltration Points: ${targetDisplayName(npc)}` : chase ? `Adjust Chase Points: ${targetDisplayName(npc)}` : `Adjust Influence Points: ${targetDisplayName(npc)}`;
      const value = await promptNumber(label, current);
      if (value === null) return;
      snapshot(encounter, action);
      if (research) encounter.researchPoints = Math.max(0, value);
      else if (individualSkill) {
        encounter.skillPointsByActor[selectedActorId] = Math.max(0, value);
        encounter.skillPoints = Object.values(encounter.skillPointsByActor).reduce((total, points) => total + Number(points || 0), 0);
      } else if (skillEncounter) encounter.skillPoints = Math.max(0, value);
      else if (individualInfiltration) npc.infiltrationPointsByActor[selectedActorId] = Math.max(0, value);
      else if (npc) npc.points = Math.max(0, value);
    } else if (action === "change-ip") {
      const npc = encounter.npcs.find((entry) => entry.id === encounter.activeNpcId);
      const delta = Number(target.dataset.delta);
      if (!Number.isFinite(delta) || delta === 0) return;
      const research = encounter.subsystemType === "research";
      const chase = encounter.subsystemType === "chase";
      const skillEncounter = encounter.subsystemType === "skill";
      const infiltration = encounter.subsystemType === "infiltration";
      const individualActorId = skillEncounter && encounter.skillScoringMode === "individual"
        ? encounterViewSelection(encounter).actorId
        : "";
      if (skillEncounter && encounter.skillScoringMode === "individual" && !individualActorId) {
        return ui.notifications.warn("Choose a participating PC before adjusting an individual score.");
      }
      const infiltrationActorId = infiltration && npc?.infiltrationScope === "individual" ? encounterViewSelection(encounter).actorId : "";
      if (infiltration && npc?.infiltrationScope === "individual" && !infiltrationActorId) return ui.notifications.warn("Choose a participating PC before adjusting an individual Infiltration score.");
      snapshot(encounter, research ? `${signed(delta)} RP` : skillEncounter ? `${signed(delta)} SP` : `${targetDisplayName(npc)}: ${signed(delta)} ${chase ? "CP" : "IP"}`);
      if (research) encounter.researchPoints = Math.max(0, Number(encounter.researchPoints) + delta);
      else if (skillEncounter && encounter.skillScoringMode === "individual") {
        encounter.skillPointsByActor[individualActorId] = Math.max(0, skillActorPoints(encounter, individualActorId) + delta);
        encounter.skillPoints = Object.values(encounter.skillPointsByActor).reduce((total, points) => total + Number(points || 0), 0);
      } else if (skillEncounter) encounter.skillPoints = Math.max(0, Number(encounter.skillPoints) + delta);
      else if (infiltration && npc?.infiltrationScope === "individual") npc.infiltrationPointsByActor[infiltrationActorId] = Math.max(0, infiltrationProgress(npc, infiltrationActorId) + delta);
      else if (npc) npc.points = Math.max(0, Number(npc.points) + delta);
    } else if (action === "apply-reward") {
      const boon = findBoon(encounter, target.dataset.id);
      const targetNpc = encounter.npcs.find((npc) => npc.id === boon?.targetNpcId);
      if (!boon || boon.kind !== "ip" || !targetNpc || boon.applied) return;
      snapshot(encounter, boon.label);
      targetNpc.points = Math.max(0, Number(targetNpc.points) + Number(boon.value));
      boon.applied = true;
    } else if (action === "declare-skill-outcome") {
      if (encounter.subsystemType !== "skill" || encounter.skillVictoryMode !== "gm") return;
      if (encounter.pendingChecks.length) return ui.notifications.warn("Resolve or cancel pending checks before declaring the outcome.");
      const outcome = target.dataset.outcome;
      if (!['victory', 'failure'].includes(outcome)) return;
      snapshot(encounter, `Declare ${outcome}`);
      encounter.skillOutcome = outcome;
      encounter.skillWinnerActorId = "";
      await ChatMessage.create({ content: `<div class="influence-chat influence-result ${outcome === "victory" ? "influence-reward" : "influence-reward-lost"}"><strong>${outcome === "victory" ? "Skill Encounter Outcome" : "Skill Encounter Failed"}</strong><p>${esc(outcome === "victory" ? (encounter.victoryText || "The GM determined the outcome.") : (encounter.failureText || "The GM determined the encounter was unsuccessful."))}</p>${encounter.skillScoringMode === "individual" ? `<p>${esc(skillScoreSummary(encounter))}</p>` : ""}</div>`, style: CONST.CHAT_MESSAGE_STYLES.OOC, flags: { [MODULE_ID]: { messageKind: "result" } } });
    } else if (action === "end-encounter") {
      if (!await foundry.applications.api.DialogV2.confirm({ window: { title: "End Encounter" }, content: "<p>End this encounter and make its Journal record available to players?</p>" })) return;
      announceInfluenceRewardsAfterSave = encounter.subsystemType === "influence" && !influenceRewardsAreVisible(encounter);
      snapshot(encounter, action);
      encounter.status = "complete";
      encounter.endedAt = Date.now();
      encounter.presentationVisible = false;
    } else if (action === "remove-effect") {
      snapshot(encounter, action);
      encounter.activeEffects = encounter.activeEffects.filter((e) => e.id !== target.dataset.id);
    } else if (action === "resolve-pending-discovery") {
      const pending = encounter.pendingDiscoveries.find((entry) => entry.id === target.dataset.id);
      if (!pending) return ui.notifications.info("That Discovery has already been resolved.");
      const selections = await collectDiscoveryChoices(pending.choices, pending.actorId, { encounterId: encounter.id, logEntryId: pending.logEntryId, userId: pending.userId });
      if (!selections.length) return;
      await resolveDiscovery(encounter.id, pending.userId, selections, pending.logEntryId);
      return this.render({ force: false });
    } else return;
    await Store.save(encounter);
    if (announceInfluenceRewardsAfterSave) await announceInfluenceRewards(encounter, action === "end-encounter" ? "Final Influence Outcomes" : "Influence Outcomes Revealed");
    if (action === "end-encounter") {
      // A completed encounter must no longer be the world's active encounter;
      // otherwise legacy state migration would correctly treat it as active on
      // the next client load.
      await Store.setActive("");
      await this.close();
      renderCinematicHud();
      renderInfluenceSidebar();
      game.socket.emit(SOCKET, { action: "close-encounter", encounterId: encounter.id });
      return;
    }
    game.socket.emit(SOCKET, { action: "refresh" });
    this.render({ force: false });
    renderCinematicHud();
    renderInfluenceSidebar();
    if (action === "declare-chase-outcome" && encounter.chaseOutcome === "victory" && encounter.victorySplashMode === "automatic") triggerVictorySplash(Store.get(encounter.id));
    if (action === "pass-obstacle") maybePromptRoundAdvance(Store.get(encounter.id));
  }
}

function sceneCarouselApi() {
  const module = game.modules.get("scene-carousel");
  const api = module?.active ? module.api : null;
  return api && typeof api.getBackdrops === "function" && typeof api.activate === "function" ? api : null;
}

function carouselScene(encounter) {
  const config = encounter?.sceneCarousel;
  if (!config || config.mode === "cinematic") return null;
  return config.mode === "scene" ? game.scenes.get(config.sceneId) ?? null : canvas.scene ?? null;
}

function carouselBackdropId(encounter) {
  const config = encounter.sceneCarousel;
  const infiltration = encounter.subsystemType === "infiltration" ? encounter.infiltration : null;
  const activeObstacle = encounter.npcs.find((entry) => entry.id === encounter.activeNpcId);
  const activeComplication = infiltration?.complications?.find((entry) => entry.runtimeObstacleId === encounter.activeNpcId && entry.triggered && !entry.resolved);
  if (activeComplication?.id && config.complicationBackdrops[activeComplication.id]) return config.complicationBackdrops[activeComplication.id];
  if (activeObstacle?.id && config.targetBackdrops[activeObstacle.id]) return config.targetBackdrops[activeObstacle.id];
  if (encounter.subsystemType === "infiltration") {
    const objective = infiltration?.objectives?.find((entry) => entry.id === activeObstacle?.infiltrationObjectiveId);
    if (objective?.id && config.objectiveBackdrops[objective.id]) return config.objectiveBackdrops[objective.id];
  }
  // Only Influence encounters have phase progression. Chase, Research, Skill,
  // and Infiltration presentations advance through their active record above.
  return (encounter.subsystemType === "influence" ? config.phaseBackdrops[String(encounter.currentPhase)] : "") || config.defaultBackdropId || "";
}

function carouselBackdropSource(encounter, backdropId) {
  if (!backdropId || encounter?.sceneCarousel?.mode === "cinematic") return "";
  const scene = carouselScene(encounter);
  const api = sceneCarouselApi();
  if (!scene || !api) return "";
  try { return api.getBackdrops(scene).find((backdrop) => backdrop.id === backdropId)?.src || ""; }
  catch (error) {
    console.warn(`${MODULE_ID} | Could not read Scene Carousel backdrops`, error);
    return "";
  }
}

function carouselRecordBackdropSource(encounter, record) {
  const config = encounter?.sceneCarousel;
  const backdropId = config?.targetBackdrops?.[record?.id] || config?.defaultBackdropId || "";
  return carouselBackdropSource(encounter, backdropId);
}

function carouselPresentationReady(encounter) {
  const scene = carouselScene(encounter);
  const api = sceneCarouselApi();
  if (!scene || !api || canvas.scene?.id !== scene.id) return false;
  const backdropId = carouselBackdropId(encounter);
  try { return !!backdropId && api.getBackdrops(scene).some((backdrop) => backdrop.id === backdropId); }
  catch (error) {
    console.warn(`${MODULE_ID} | Could not read Scene Carousel backdrops`, error);
    return false;
  }
}

async function syncCarouselPresentation(encounter, { notify = false } = {}) {
  if (!game.user.isGM || !carouselPresentationReady(encounter)) return false;
  const scene = carouselScene(encounter);
  const backdropId = carouselBackdropId(encounter);
  // Carousel can change independently of the encounter. Read its documents,
  // rather than treating a previous activation request as the current state.
  const backdropSource = carouselBackdropSource(encounter, backdropId);
  const backdropTile = scene.tiles.find((tile) => tile.getFlag("scene-carousel", "role") === "backdrop");
  if (scene.getFlag("scene-carousel", "activeId") === backdropId && backdropTile?.texture.src === backdropSource) return true;
  try {
    await sceneCarouselApi().activate(scene, backdropId);
    return true;
  } catch (error) {
    console.error(`${MODULE_ID} | Scene Carousel backdrop change failed`, error);
    if (notify) ui.notifications.warn("Scene Carousel could not switch to that backdrop. The encounter's cinematic overlay is still available.");
    return false;
  }
}

function renderCinematicHud() {
  let hud = document.getElementById("influence-cinematic-hud");
  if (!hud) {
    hud = document.createElement("section");
    hud.id = "influence-cinematic-hud";
    document.body.append(hud);
  }
  const encounter = Store.get();
  if (!encounter || encounter.status !== "active" || !encounter.presentationVisible) {
    hud.className = "";
    hud.innerHTML = "";
    return;
  }
  if (carouselPresentationReady(encounter)) {
    void syncCarouselPresentation(encounter);
    hud.className = "";
    hud.innerHTML = "";
    return;
  }
  const selection = encounterViewSelection(encounter);
  const personalInfluenceView = !game.user.isGM && encounter.subsystemType === "influence";
  const actor = game.actors.get(personalInfluenceView ? selection.actorId : encounter.activeActorId);
  // Player clients use their own selected source for Research and their own
  // PC/target pair for Influence. The GM keeps the shared adjudication view.
  const selectedNpcId = personalInfluenceView || encounter.subsystemType === "research"
    ? selection.npcId
    : encounter.activeNpcId;
  const npc = encounter.npcs.find((entry) => entry.id === selectedNpcId) ?? encounter.npcs[0];
  const actorName = participantDisplayName(encounter, actor);
  const npcName = targetDisplayName(npc);
  const isChase = encounter.subsystemType === "chase";
  const showsChaseSubject = isChase && encounter.chaseType !== "beat-clock";
  const actorHtml = actor
    ? `<figure class="influence-speaker influence-speaker-pc"><img src="${esc(participantPortrait(actor))}" alt="${esc(actorName)}"><figcaption>${esc(actorName)}</figcaption></figure>`
    : `<figure class="influence-speaker influence-speaker-empty"><div class="influence-silhouette"><i class="fa-solid fa-user"></i></div><figcaption>Choose a participant</figcaption></figure>`;
  const npcHtml = npc
    ? `<figure class="influence-speaker influence-speaker-npc"><img src="${esc(npc.image)}" alt="${esc(npcName)}"><figcaption>${esc(npcName)}</figcaption></figure>`
    : "";
  const subject = encounter.chaseSubject ?? {};
  const subjectName = String(subject.nickname ?? "").trim() || subject.name || "Chase Objective";
  const subjectHtml = `<figure class="influence-speaker influence-speaker-subject"><img src="${esc(subject.image || "icons/svg/mystery-man.svg")}" alt="${esc(subjectName)}"><figcaption><small>${esc(subject.label || "Objective")}</small>${esc(subjectName)}</figcaption></figure>`;
  const infiltrationObjectiveForActor = encounter.subsystemType === "infiltration"
    ? infiltrationActorObjective(encounter, actor?.id)
    : null;
  const cinematicBackground = encounter.subsystemType === "research"
    ? (npc?.cinematicBackgroundImage || encounter.backgroundImage)
    : encounter.subsystemType === "infiltration"
      ? (infiltrationObjectiveForActor?.image || encounter.backgroundImage)
      : encounter.backgroundImage;
  hud.className = "visible";
  hud.style.setProperty("--influence-blur", `${Number(encounter.backgroundBlur) || 0}px`);
  hud.innerHTML = `<div class="influence-cinematic-backdrop"${cinematicBackground ? ` style="background-image:url('${esc(cinematicBackground)}')"` : ""}></div><div class="influence-cinematic-stage ${showsChaseSubject ? "chase" : ""}">${actorHtml}<div class="influence-conversation-mark"><i class="fa-solid ${isChase ? "fa-arrow-right" : "fa-comments"}"></i></div>${npcHtml}${showsChaseSubject ? `<div class="influence-conversation-mark"><i class="fa-solid fa-arrow-right"></i></div>${subjectHtml}` : ""}</div>`;
}

function showVictorySplash(encounter) {
  document.getElementById("influence-victory-splash")?.remove();
  const splash = document.createElement("div");
  splash.id = "influence-victory-splash";
  splash.innerHTML = `${encounter.victorySplashImage ? `<img class="victory-splash-image" src="${esc(encounter.victorySplashImage)}" alt="">` : ""}<div class="victory-splash-shade"></div><div class="victory-splash-content"><i class="fa-solid fa-trophy"></i><h1>${esc(encounter.victorySplashText || "You Win!")}</h1><p>${esc(chaseVictoryMessage(encounter))}</p><button type="button"><i class="fa-solid fa-xmark"></i> Close</button></div>`;
  splash.querySelector("button")?.addEventListener("click", () => splash.remove());
  splash.addEventListener("click", (event) => { if (event.target === splash) splash.remove(); });
  document.body.append(splash);
  requestAnimationFrame(() => splash.classList.add("visible"));
}

function triggerVictorySplash(encounter) {
  if (!encounter || encounter.subsystemType !== "chase" || encounter.chaseOutcome !== "victory") return;
  showVictorySplash(encounter);
  if (game.user.isGM) game.socket.emit(SOCKET, { action: "victory-splash", encounterId: encounter.id });
}

class InfluenceSidebar extends foundry.applications.sidebar.tabs.JournalDirectory {
  static tabName = "influenceEncounters";
  static DEFAULT_OPTIONS = foundry.utils.mergeObject(super.DEFAULT_OPTIONS, {
    id: "influence-encounters",
    classes: [MODULE_ID, "influence-sidebar"],
    window: { title: "Influence Encounter", icon: "fa-solid fa-comments", resizable: true }
  }, { inplace: false });

  get title() { return "Influence Encounters"; }

  // JournalDirectory normally knows it belongs to Foundry's built-in journal
  // tab. Our registered sidebar tab needs the same documented V2 insertion
  // point, otherwise it is rendered under <body> and can never be shown.
  async _insertElement(element, options) {
    const content = document.getElementById("sidebar-content");
    if (content) content.append(element);
    else await super._insertElement(element, options);
  }

  _removeElement(element) {
    element.remove();
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    context.documentName = "Encounter";
    context.folderIcon = "fa-solid fa-folder";
    return context;
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    const element = this.element;
    for (const button of element.querySelectorAll(".create-entry")) {
      const span = button.querySelector("span");
      if (span) span.replaceChildren("Create Encounter");
      button.setAttribute("aria-label", "Create Encounter");
      button.setAttribute("data-tooltip", "Create Encounter");
    }
    const search = element.querySelector('input[name="search"]');
    if (search) {
      search.placeholder = "Search Encounters";
      search.setAttribute("aria-label", "Search Encounters");
    }
    for (const entry of element.querySelectorAll(".directory-item.entry[data-entry-id]")) {
      const record = game.journal.get(entry.dataset.entryId);
      if (!encounterRecordFlag(record)) continue;
      const image = record.img || record.getFlag(MODULE_ID, "data")?.image;
      if (!image || entry.querySelector("img.thumbnail")) continue;
      const thumbnail = document.createElement("img");
      thumbnail.className = "thumbnail";
      thumbnail.src = image;
      thumbnail.alt = "";
      entry.prepend(thumbnail);
    }
  }

  async _prepareDirectoryContext(context, options) {
    await super._prepareDirectoryContext(context, options);
    const isEncounterFolder = (folder) => folder?.getFlag?.(MODULE_ID, "encounterFolder") === true;
    const prune = (node) => {
      if (!node) return null;
      // Foundry shares this tree with the Journal directory. Copy tree nodes,
      // not the native Folder/JournalEntry documents, before filtering our view.
      const filtered = { ...node };
      if (Array.isArray(node.entries)) filtered.entries = node.entries.filter(encounterRecordFlag);
      if (Array.isArray(node.children)) filtered.children = node.children.filter((child) => isEncounterFolder(child.folder)).map(prune).filter(Boolean);
      if (Array.isArray(node.folders)) filtered.folders = node.folders.filter((child) => isEncounterFolder(child.folder ?? child)).map(prune).filter(Boolean);
      return !filtered.folder || isEncounterFolder(filtered.folder) || filtered.entries?.length || filtered.children?.length || filtered.folders?.length ? filtered : null;
    };
    context.tree = prune(context.tree);
  }

  async _onClickEntry(event, target) {
    const element = target?.closest?.("[data-entry-id]") ?? target;
    const record = game.journal.get(element?.dataset?.entryId);
    const encounter = record?.getFlag?.(MODULE_ID, "data");
    if (!encounter) return;
    event.preventDefault();
    return openSidebarEncounter(encounter.id);
  }

  async _onCreateEntry(event, target) {
    event.preventDefault();
    return openCreateEncounterDialog(event, target?.closest?.("[data-folder-id]")?.dataset?.folderId || "");
  }

  async _onCreateFolder(event, target) {
    event.preventDefault();
    const folder = await Folder.create({
      name: "New Encounter Folder",
      type: "JournalEntry",
      folder: target?.closest?.("[data-folder-id]")?.dataset?.folderId || null,
      sorting: "a",
      flags: { [MODULE_ID]: { encounterFolder: true } }
    });
    return folder?.sheet?.render({ force: true });
  }

  _getEntryContextOptions() {
    const getEncounter = (target) => {
      const element = target?.[0] ?? target;
      const recordId = element?.dataset?.entryId ?? element?.closest?.("[data-entry-id]")?.dataset?.entryId;
      return game.journal.get(recordId)?.getFlag(MODULE_ID, "data") ?? null;
    };
    return [{
      label: "Edit",
      icon: "fa-solid fa-pen",
      onClick: (_event, target) => new EncounterEditor(getEncounter(target)).render({ force: true })
    }, {
      label: "Resume",
      icon: "fa-solid fa-play",
      visible: (target) => getEncounter(target)?.status === "paused",
      onClick: (_event, target) => resumeEncounter(getEncounter(target).id)
    }, {
      label: "Pause",
      icon: "fa-solid fa-pause",
      visible: (target) => {
        const encounter = getEncounter(target);
        // Older saved encounters predate the explicit status field. Their
        // active setting remains authoritative unless they are paused.
        return !!encounter && encounter.id === Store.activeId() && encounter.status !== "paused";
      },
      onClick: (_event, target) => pauseEncounter(getEncounter(target).id)
    }, {
      label: "Activate",
      icon: "fa-solid fa-play",
      visible: (target) => {
        const encounter = getEncounter(target);
        return !!encounter && encounter.status !== "paused" && encounter.id !== Store.activeId();
      },
      onClick: (_event, target) => activateEncounter(getEncounter(target).id)
    }, {
      label: "Duplicate as New Draft",
      icon: "fa-solid fa-copy",
      onClick: (_event, target) => duplicateEncounter(getEncounter(target).id)
    }, {
      label: "Export Data",
      icon: "fa-solid fa-file-export",
      onClick: (_event, target) => exportEncounterData(getEncounter(target).id)
    }, {
      label: "Import Data",
      icon: "fa-solid fa-file-import",
      onClick: () => importEncounterData()
    }, {
      label: "Delete",
      icon: "fa-solid fa-trash",
      onClick: (_event, target) => deleteEncounter(getEncounter(target).id)
    }];
  }

}

// Players retain the focused active-encounter summary rather than receiving a
// private JournalEntry directory. The GM alone gets the native document
// directory, which is where folders and drag/drop administration belong.
class InfluencePlayerSidebar extends HandlebarsApplicationMixin(foundry.applications.sidebar.AbstractSidebarTab) {
  static tabName = "influenceEncounters";
  static DEFAULT_OPTIONS = {
    classes: [MODULE_ID, "influence-sidebar"],
    actions: {
      "clear-search": (event, target) => handleSidebarAction({ currentTarget: target }),
      "open-encounter": (event, target) => handleSidebarAction({ currentTarget: target })
    },
    window: { title: "Influence Encounter", icon: "fa-solid fa-comments", resizable: true }
  };
  static PARTS = {
    sidebar: { template: `modules/${MODULE_ID}/templates/sidebar.hbs`, root: true, scrollable: [".influence-sidebar-content"] }
  };
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const sidebar = renderInfluenceSidebarContent();
    return { ...context, content: sidebar.html, isGM: false, isDirectory: false };
  }
  _onClickAction(event, target) {
    event.preventDefault();
    return handleSidebarAction({ currentTarget: target });
  }
}

function renderInfluenceSidebar() {
  return ui.influenceEncounters?.render({ force: true });
}

function renderInfluenceSidebarContent() {
  const panel = document.createElement("div");
  const encounter = Store.get();
  if (game.user.isGM) {
    panel.classList.add("directory");
    panel.innerHTML = renderEncounterDirectory();
  } else if (!encounter) {
    panel.classList.remove("directory");
    panel.innerHTML = '<div class="influence-sidebar-body"><p>No active encounter.</p></div>';
  } else {
    panel.classList.remove("directory");
    const research = encounter.subsystemType === "research";
    const chase = encounter.subsystemType === "chase";
    const skillEncounter = encounter.subsystemType === "skill";
    const infiltration = encounter.subsystemType === "infiltration";
    const actors = encounterParticipants(encounter);
    const selection = encounterViewSelection(encounter);
    const actorRows = actors.map((actor) => {
      const acted = !!encounter.actorsActed?.[actor.id];
      const owned = canUserControlActor(actor);
      const selected = actor.id === selection.actorId;
      const score = skillEncounter && encounter.skillScoringMode === "individual" && encounter.publicPoints ? ` <small>${skillActorPoints(encounter, actor.id)} SP</small>` : "";
      const contents = `<img src="${esc(participantPortrait(actor))}" alt=""><span>${esc(participantDisplayName(encounter, actor))}${score}</span><i class="fa-solid ${acted ? "fa-check" : "fa-hourglass"}" title="${acted ? "Acted this round" : "Has not acted"}"></i>`;
      return owned
        ? `<button type="button" data-action="select-participant" data-id="${actor.id}" class="influence-sidebar-person ${acted ? "acted" : ""} ${selected ? "selected" : ""}" ${acted && !manualEncounterMode(encounter) ? "disabled" : ""} title="${acted && !manualEncounterMode(encounter) ? "This PC has already acted" : `Review as ${esc(participantDisplayName(encounter, actor))}`}">${contents}</button>`
        : `<div class="influence-sidebar-person ${acted ? "acted" : ""}">${contents}</div>`;
    }).join("");
    const isBeatClock = chase && encounter.chaseType === "beat-clock";
    const obscureChaseCourse = chase && encounter.obscureFutureObstacles;
    const selectedInfiltrationObjective = infiltration ? infiltrationActorObjective(encounter, selection.actorId) : null;
    const visibleSources = encounter.npcs.filter((npc, index) => npc.availability !== "hidden"
      && (!chase || chaseObstacleVisible(encounter, npc, false))
      && (!infiltration || (selectedInfiltrationObjective && npc.infiltrationObjectiveId === selectedInfiltrationObjective.id && selectedInfiltrationObjective.visibleToPlayers && infiltrationObstacleVisibleToPlayer(encounter, npc, selection.actorId))));
    const npcRows = visibleSources.map((npc) => {
      const completed = chase && chaseObstacleComplete(npc);
      const disabled = chase && !chaseObstacleAvailable(encounter, npc);
      const subjectMarker = chase && !isBeatClock && !obscureChaseCourse && encounter.npcs.indexOf(npc) === encounter.opponentPosition ? ` <small><i class="fa-solid fa-location-dot"></i> ${esc(encounter.chaseSubject?.label || "Subject")}</small>` : "";
      const actorState = research && selection.actorId ? researchActorState(npc, selection.actorId) : null;
      const actorStatus = actorState ? ` <small>Your PC: ${encounter.publicPoints ? `${actorState.points}${actorState.maximum ? `/${actorState.maximum}` : ""} RP · ` : ""}${esc(actorState.availability)}</small>` : "";
      const sourceStatus = encounter.publicPoints ? ` <small>${npc.points}${npc.maximumPoints ? `/${npc.maximumPoints}` : ""} RP</small>` : "";
      return `<div class="influence-sidebar-npc ${npc.id === selection.npcId ? "active" : ""} ${completed ? "chase-complete" : ""}"><button data-action="select-npc" data-id="${npc.id}" ${disabled ? "disabled" : ""} title="Review and select ${esc(targetDisplayName(npc))}"><img src="${esc(npc.image)}" alt=""><span>${completed ? '<i class="fa-solid fa-circle-check"></i> ' : ""}${esc(targetDisplayName(npc))}${completed ? " · Overcome" : ""}${subjectMarker}${research ? `${sourceStatus}${actorStatus}` : chase ? ` <small>${npc.points}/${npc.maximumPoints} CP</small>` : ""}</span></button></div>`;
    }).join("");
    const activeNpc = visibleSources.find((npc) => npc.id === selection.npcId)
      ?? visibleSources.find((npc) => npc.id === encounter.activeNpcId)
      ?? visibleSources[0];
    const points = research ? encounter.researchPoints : skillEncounter && encounter.skillScoringMode === "individual" ? skillActorPoints(encounter, selection.actorId) : skillEncounter ? encounter.skillPoints : activeNpc?.points ?? 0;
    const pointLabel = research ? "RP" : chase ? "CP" : skillEncounter ? "SP" : "IP";
    const researchDisabled = research && !researchSourceAvailableForActor(activeNpc, selection.actorId) ? " disabled" : "";
    const actions = manualEncounterMode(encounter) ? "" : research ? `<button data-action="research"${researchDisabled}><i class="fa-solid fa-book-open"></i> Research</button>` : chase ? '<button data-action="chase"><i class="fa-solid fa-person-running"></i> Make a Check</button>' : skillEncounter ? '<button data-action="skill"><i class="fa-solid fa-dice-d20"></i> Make a Check</button>' : '<button data-action="discovery"><i class="fa-solid fa-magnifying-glass"></i> Discovery</button><button data-action="influence"><i class="fa-solid fa-comments"></i> Influence</button>';
    const chaseStatus = !isBeatClock && obscureChaseCourse ? `<p class="chase-relative-status">The ${esc(encounter.chaseSubject?.label || "Subject")} is ${encounter.chaseType === "run-away" || /pursuer/i.test(encounter.chaseSubject?.label || "") ? "behind you" : "ahead of you"}.</p>` : "";
    const skillGoal = skillEncounter && encounter.skillVictoryMode === "goal" ? `/${encounter.skillPointGoal}` : "";
    const manualNotice = manualEncounterMode(encounter) ? '<p class="hint influence-manual-mode-note">Manual Mode: roll at the table; your GM records the outcome.</p>' : "";
    panel.innerHTML = `<header class="influence-sidebar-header"><div><h2>${esc(encounter.name)}</h2><p>${research ? `${encounter.researchInterval.value} ${esc(encounter.researchInterval.unit)} interval` : (chase || skillEncounter) ? `Round ${encounter.currentRound}${(skillEncounter || isBeatClock) && encounter.roundLimit ? ` of ${encounter.roundLimit}` : ""}` : `Phase ${encounter.currentPhase} of ${encounter.phases}`}</p></div><strong>${game.user.isGM || encounter.publicPoints ? `${points}${chase && activeNpc?.maximumPoints ? `/${activeNpc.maximumPoints}` : skillGoal} ${pointLabel}` : `— ${pointLabel}`}</strong></header><div class="influence-sidebar-body"><h3>PCs in the Encounter</h3><div class="influence-sidebar-people">${actorRows || "<p>No participants.</p>"}</div><h3>${research ? "Research Sources" : chase ? "Chase Course" : skillEncounter ? "Skill Challenges" : "Influence Targets"}</h3>${chaseStatus}<div class="influence-sidebar-npcs">${npcRows}</div>${manualNotice}<div class="influence-sidebar-actions"><button data-action="open"><i class="fa-solid fa-up-right-from-square"></i> Open Encounter</button>${encounter.status === "active" && !encounter.skillOutcome ? actions : ""}</div></div>`;
  }
  return { html: panel.innerHTML, directory: panel.classList.contains("directory") };
}

function encounterDirectoryEntry(entry) {
  const active = entry.id === Store.activeId() && entry.status === "active";
  const paused = entry.status === "paused";
  return `<li class="directory-item document influence-sidebar-encounter ${active ? "active" : ""} ${paused ? "paused" : ""}" data-entry-id="${entry.id}" data-folder-id="${esc(entry.folderId)}" draggable="true" tabindex="0"><img class="thumbnail" src="${esc(entry.image)}" alt=""><button type="button" class="document-name ellipsis" data-action="open-encounter" data-id="${entry.id}">${esc(entry.name)}${paused ? " (Paused)" : ""}</button>${active ? '<i class="fa-solid fa-play influence-active-marker" data-tooltip="Active Encounter"></i>' : paused ? '<i class="fa-solid fa-pause influence-active-marker" data-tooltip="Paused Encounter"></i>' : ""}</li>`;
}

function renderEncounterDirectory() {
  const query = influenceSidebarSearch.trim().toLowerCase();
  const encounters = Object.values(Store.all()).map(normalizeEncounterCollections)
    .filter((entry) => !query || entry.name.toLowerCase().includes(query));
  const folders = FolderStore.all().sort((a, b) => a.name.localeCompare(b.name));
  const folderIds = new Set(folders.map((folder) => folder.id));
  const rootEntries = encounters.filter((entry) => !entry.folderId || !folderIds.has(entry.folderId));
  const folderHtml = folders.map((folder) => {
    const children = encounters.filter((entry) => entry.folderId === folder.id).sort(folder.sorting === "m"
      ? (a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0)
      : (a, b) => a.name.localeCompare(b.name));
    if (query && !children.length && !folder.name.toLowerCase().includes(query)) return "";
    const expanded = query || !collapsedInfluenceFolders.has(folder.id);
    const colorStyle = folder.color ? ` style="background-color:${esc(folder.color)}"` : "";
    const borderStyle = folder.color ? ` style="border-left-color:${esc(folder.color)}"` : "";
    return `<li class="directory-item folder flexcol influence-folder ${expanded ? "expanded" : ""}" data-folder-id="${folder.id}"><header class="folder-header"${colorStyle}><button type="button" class="folder-toggle" data-action="toggle-folder" data-folder-id="${folder.id}" aria-expanded="${expanded}" aria-label="${expanded ? "Collapse" : "Expand"} ${esc(folder.name)}"><i class="fa-solid fa-folder-${expanded ? "open" : "closed"} fa-fw" inert></i><span class="folder-name ellipsis">${esc(folder.name)}</span></button><button type="button" class="create-button create-entry icon icon-plus fa-solid fa-comments" data-action="new-encounter" data-folder-id="${folder.id}" data-tooltip aria-label="Create Encounter"></button></header><ol class="subdirectory plain"${borderStyle}>${children.map(encounterDirectoryEntry).join("")}</ol></li>`;
  }).join("");
  return `<header class="directory-header"><div class="header-actions action-buttons flexrow"><button type="button" data-action="new-encounter"><i class="fa-solid fa-file-circle-plus"></i> Create Encounter</button><button type="button" data-action="new-folder"><i class="fa-solid fa-folder-plus"></i> Create Folder</button></div><search class="directory-search"><i class="fa-solid fa-magnifying-glass"></i><input type="search" name="search" value="${esc(influenceSidebarSearch)}" autocomplete="off" placeholder="Search Encounters"><button type="button" class="inline-control icon fa-solid fa-xmark" data-action="clear-search" aria-label="Clear Search"></button></search></header><ol class="directory-list plain">${rootEntries.sort((a, b) => a.name.localeCompare(b.name)).map(encounterDirectoryEntry).join("")}${folderHtml}${!encounters.length && !folders.length ? '<li class="directory-item"><p class="hint">No influence encounters found.</p></li>' : ""}</ol>`;
}

function activateEncounterDirectoryListeners(panel, signal) {
  const encounterDragType = "application/x-influence-encounter";
  const isEncounterDrag = (event) => Array.from(event.dataTransfer?.types ?? []).includes(encounterDragType);
  const encounterDragId = (event) => event.dataTransfer?.getData(encounterDragType);
  const root = panel.querySelector(":scope > .directory-list");
  const search = panel.querySelector('.directory-search input[name="search"]');
  search?.addEventListener("input", () => {
    influenceSidebarSearch = search.value;
    const query = influenceSidebarSearch.trim().toLowerCase();
    panel.querySelectorAll(".influence-sidebar-encounter").forEach((entry) => {
      entry.hidden = !!query && !entry.querySelector(".document-name")?.textContent.toLowerCase().includes(query);
    });
    panel.querySelectorAll(".influence-folder").forEach((folder) => {
      const folderMatches = folder.querySelector(".folder-name")?.textContent.toLowerCase().includes(query);
      const childMatches = [...folder.querySelectorAll(".influence-sidebar-encounter")].some((entry) => !entry.hidden);
      folder.hidden = !!query && !folderMatches && !childMatches;
    });
  }, { signal });
  // Delegate from the V2 sidebar root. Re-rendering the sidebar no longer
  // leaves individual folder or encounter listeners attached to stale nodes.
  panel.addEventListener("dragstart", (event) => {
    const entry = event.target.closest(".influence-sidebar-encounter");
    if (!entry || !event.dataTransfer) return;
    event.dataTransfer.setData(encounterDragType, entry.dataset.entryId);
    event.dataTransfer.setData("text/plain", entry.dataset.entryId);
    event.dataTransfer.effectAllowed = "move";
  }, { signal });
  panel.addEventListener("contextmenu", (event) => {
    const header = event.target.closest(".influence-folder > .folder-header");
    if (!header) return;
    event.preventDefault();
    event.stopPropagation();
    showFolderContextMenu(event, header.closest(".influence-folder")?.dataset.folderId);
  }, { signal });
  panel.addEventListener("dragover", (event) => {
    if (!isEncounterDrag(event)) return;
    const folder = event.target.closest(".influence-folder");
    const isRootDrop = !!root?.contains(event.target);
    if (!folder && !isRootDrop) return;
    event.preventDefault();
    folder?.classList.add("droptarget");
    event.dataTransfer.dropEffect = "move";
  }, { signal });
  panel.addEventListener("dragleave", (event) => {
    const folder = event.target.closest(".influence-folder");
    if (folder && !folder.contains(event.relatedTarget)) folder.classList.remove("droptarget");
  }, { signal });
  panel.addEventListener("dragend", () => panel.querySelectorAll(".influence-folder.droptarget").forEach((folder) => folder.classList.remove("droptarget")), { signal });
  panel.addEventListener("drop", async (event) => {
    if (!isEncounterDrag(event)) return;
    const folder = event.target.closest(".influence-folder");
    const isRootDrop = !!root?.contains(event.target);
    if (!folder && !isRootDrop) return;
    event.preventDefault();
    event.stopPropagation();
    const id = encounterDragId(event);
    if (!id) return;
    panel.querySelectorAll(".influence-folder.droptarget").forEach((target) => target.classList.remove("droptarget"));
    await moveEncounterToFolder(id, folder?.dataset.folderId || "");
  }, { signal });
}

function openSidebarEncounter(id) {
  if (!game.user.isGM) return;
  return id === Store.activeId() && Store.get(id)?.status === "active"
    ? renderTracker(true)
    : new EncounterEditor(Store.get(id)).render({ force: true });
}

async function moveEncounterToFolder(id, folderId) {
  const encounter = Store.get(id);
  if (!encounter || encounter.folderId === folderId) return;
  encounter.folderId = folderId;
  await Store.save(encounter);
  renderInfluenceSidebar();
  if (game.user.isGM) game.socket.emit(SOCKET, { action: "refresh" });
}

async function promptEncounterFolderMove(event, encounterId) {
  const encounter = Store.get(encounterId);
  if (!encounter) return;
  const folders = FolderStore.all().sort((a, b) => a.name.localeCompare(b.name));
  const options = [`<option value="">Unfiled</option>`, ...folders.map((folder) => `<option value="${esc(folder.id)}"${folder.id === encounter.folderId ? " selected" : ""}>${esc(folder.name)}</option>`)].join("");
  return foundry.applications.api.DialogV2.prompt({
    window: { title: "Move Encounter to Folder" },
    content: `<div><div class="form-group"><label>Folder</label><div class="form-fields"><select name="folder">${options}</select></div></div></div>`,
    ok: {
      label: "Move",
      callback: async (_event, button) => moveEncounterToFolder(encounterId, new foundry.applications.ux.FormDataExtended(button.form).object.folder || "")
    },
    position: { width: 320, left: event.clientX, top: event.clientY }
  });
}

class InfluenceFolderConfig extends foundry.applications.sheets.FolderConfig {
  _onRender(context, options) {
    super._onRender(context, options);
    const picker = this.element.querySelector('color-picker[name="color"]');
    if (!picker) return;
    const captureColor = () => { this.pendingFolderColor = picker.value; };
    picker.addEventListener("input", captureColor, { signal: this._folderColorAbort?.signal });
    picker.addEventListener("change", captureColor, { signal: this._folderColorAbort?.signal });
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    if (this.influenceFolderId) {
      context.name = this.document.name;
      context.namePlaceholder = this.document.name;
      context.buttons = [{ type: "submit", icon: "fa-solid fa-floppy-disk", label: "Update Folder" }];
    }
    return context;
  }

  async _processSubmitData(_event, form, submitData) {
    const folders = FolderStore.all();
    const id = this.influenceFolderId || randomID();
    // Foundry's form-associated color-picker can retain its new value without
    // including it in FormDataExtended until another ordinary field changes.
    // Read the live custom element value at submission time.
    const colorPicker = form.elements.namedItem("color") ?? form.querySelector('color-picker[name="color"]');
    const liveColor = colorPicker?.value;
    const submittedColor = this.pendingFolderColor || liveColor || submitData.color?.css || submitData.color;
    const folder = {
      id,
      name: submitData.name?.trim() || "Folder",
      color: submittedColor ? String(submittedColor) : "#000000",
      sorting: submitData.sorting === "m" ? "m" : "a"
    };
    const index = folders.findIndex((entry) => entry.id === id);
    if (index >= 0) folders[index] = folder;
    else folders.push(folder);
    await FolderStore.save(folders);
    return {};
  }
}

function openEncounterFolderConfig(event, existingFolder = null) {
  const FolderClass = foundry.documents.Folder.implementation;
  const folder = new FolderClass({
    name: existingFolder?.name || "Folder",
    type: "JournalEntry",
    color: existingFolder?.color || "#000000",
    sorting: existingFolder?.sorting === "m" ? "m" : "a"
  });
  const application = new InfluenceFolderConfig({
    document: folder,
    position: {
      top: event?.currentTarget?.offsetTop ?? event?.target?.offsetTop ?? 0,
      left: window.innerWidth - 790
    }
  });
  // ApplicationV2 discards undeclared option keys. Keep the custom folder ID
  // on the application instance so configuring a folder updates it in place.
  application.influenceFolderId = existingFolder?.id || "";
  application.pendingFolderColor = existingFolder?.color || "#000000";
  return application.render({ force: true });
}

function createEncounterFolder(event) {
  return openEncounterFolderConfig(event);
}

async function openCreateEncounterDialog(event, folderId = "") {
  if (!game.user.isGM) return;
  const folders = FolderStore.all().sort((a, b) => a.name.localeCompare(b.name));
  const content = document.createElement("div");
  content.innerHTML = await foundry.applications.handlebars.renderTemplate("templates/sidebar/document-create.html", {
    name: "",
    defaultName: "New Influence Encounter",
    folder: folderId,
    folders,
    hasFolders: folders.length > 0,
    hasTypes: true,
    type: "single",
    types: [
      { value: "single", label: "Influence — Single NPC" },
      { value: "multiple", label: "Influence — Multiple NPCs" },
      { value: "research", label: "Research" },
      { value: "chase", label: "Chase" },
        { value: "skill", label: "Skill Encounter" },
        { value: "infiltration", label: "Infiltration" },
      ...(game.system.id === "sf2e" ? [{ value: "starship", label: "Cinematic Starship" }] : [])
    ],
    typeHint: ""
  });

  return foundry.applications.api.DialogV2.prompt({
    content,
    window: { title: "Create Encounter" },
    position: {
      width: 320,
      left: window.innerWidth - 630,
      top: event?.currentTarget?.offsetTop ?? 0
    },
    ok: {
      label: "Create Encounter",
      callback: async (_event, button) => {
        const data = new foundry.applications.ux.FormDataExtended(button.form).object;
        const encounter = deepClone(DEFAULT_ENCOUNTER);
        encounter.id = randomID();
        encounter.subsystemType = ["research", "chase", "skill", "infiltration", "starship"].includes(data.type) ? data.type : "influence";
        encounter.name = data.name?.trim() || (encounter.subsystemType === "research" ? "New Research Encounter" : encounter.subsystemType === "chase" ? "New Chase" : encounter.subsystemType === "skill" ? "New Skill Encounter" : encounter.subsystemType === "infiltration" ? "New Infiltration" : encounter.subsystemType === "starship" ? "New Cinematic Starship Encounter" : "New Influence Encounter");
        encounter.encounterType = ["multiple", "research", "chase", "skill", "infiltration", "starship"].includes(data.type) ? "multiple" : "single";
        if (encounter.subsystemType === "research") {
          encounter.promptAdvanceWhenAllActed = true;
          encounter.researchThresholds = [
            [2, "First Discovery"],
            [4, "Second Discovery"],
            [6, "Third Discovery"],
            [8, "Fourth Discovery"]
          ].map(([points, label]) => ({ id: randomID(), points, label, text: "", boons: [] }));
        }
        if (encounter.subsystemType === "chase") {
          encounter.npcs = [];
          encounter.discovery = [];
          encounter.influence = [];
          encounter.image = DEFAULT_ENCOUNTER_ICON;
        }
        if (encounter.subsystemType === "skill") {
          encounter.discovery = [];
          encounter.influence = [];
          encounter.image = DEFAULT_ENCOUNTER_ICON;
          encounter.backgroundImage = DEFAULT_CINEMATIC_IMAGE;
          encounter.npcs = [{ id: randomID(), name: "General Challenge", image: DEFAULT_CHALLENGE_IMAGE, actorId: "", points: 0, maximumPoints: 0, availability: "available", requirements: "", background: "", discovery: [], influence: [], thresholds: [], completionMode: "all-success", designatedActorId: "", failureConsequence: "", completed: false, skillProgress: { successes: {}, failures: {} } }];
          encounter.roundLimit = 3;
        }
        if (encounter.subsystemType === "infiltration") {
          encounter.npcs = [];
          encounter.discovery = [];
          encounter.influence = [];
          encounter.image = DEFAULT_ENCOUNTER_ICON;
          encounter.infiltration = defaultInfiltrationData();
          encounter.dcVisibility = "relative";
        }
        if (encounter.subsystemType === "starship") {
          encounter.npcs = [];
          encounter.discovery = [];
          encounter.influence = [];
          encounter.image = DEFAULT_ENCOUNTER_ICON;
          encounter.roundLimit = 0;
          encounter.dcVisibility = "relative";
          encounter.starship = defaultStarshipData();
        }
        encounter.folderId = data.folder || "";
        normalizeEncounterCollections(encounter);
        if (encounter.npcs[0]) encounter.npcs[0].name = encounter.name;
        await Store.save(encounter);
        new EncounterEditor(Store.get(encounter.id)).render({ force: true });
        return encounter;
      }
    }
  });
}

function showFolderContextMenu(event, folderId) {
  const folder = FolderStore.all().find((entry) => entry.id === folderId);
  if (!folder) return;
  closeEncounterContextMenu();
  const menu = document.createElement("nav");
  menu.id = "influence-encounter-context-menu";
  menu.className = "influence-context-menu";
  menu.innerHTML = '<button type="button" data-folder-action="edit"><i class="fa-solid fa-pen"></i> Edit Folder</button><button type="button" data-folder-action="remove"><i class="fa-solid fa-folder-minus"></i> Remove Folder</button><hr><button type="button" data-folder-action="delete"><i class="fa-solid fa-trash"></i> Delete All</button>';
  document.body.append(menu);
  const bounds = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(event.clientX, window.innerWidth - bounds.width - 8)}px`;
  menu.style.top = `${Math.min(event.clientY, window.innerHeight - bounds.height - 8)}px`;
  menu.querySelector('[data-folder-action="edit"]').addEventListener("click", () => {
    closeEncounterContextMenu();
    openEncounterFolderConfig(event, folder);
  });
  menu.querySelector('[data-folder-action="remove"]').addEventListener("click", async () => {
    closeEncounterContextMenu();
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: "Remove Folder" },
      content: "<p><strong>Are you sure?</strong> Folder will be deleted and all contents moved to the parent folder.</p>"
    });
    if (!confirmed) return;
    const encounters = Store.all();
    for (const encounter of Object.values(encounters)) {
      if (encounter.folderId === folder.id) encounter.folderId = "";
    }
    await game.settings.set(MODULE_ID, SETTINGS.encounters, encounters);
    collapsedInfluenceFolders.delete(folder.id);
    await FolderStore.save(FolderStore.all().filter((entry) => entry.id !== folder.id));
    if (game.user.isGM) game.socket.emit(SOCKET, { action: "refresh" });
  });
  menu.querySelector('[data-folder-action="delete"]').addEventListener("click", async () => {
    closeEncounterContextMenu();
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: "Delete All" },
      content: "<p><strong>Are you sure?</strong> This folder and all its contents will be permanently deleted and cannot be recovered.</p>"
    });
    if (!confirmed) return;
    const encounters = Store.all();
    const deleted = Object.values(encounters).filter((encounter) => encounter.folderId === folder.id);
    const journalIds = deleted.map((encounter) => encounter.journalId).filter((id) => game.journal.has(id));
    if (journalIds.length) await JournalEntry.deleteDocuments(journalIds);
    for (const encounter of deleted) delete encounters[encounter.id];
    await game.settings.set(MODULE_ID, SETTINGS.encounters, encounters);
    if (deleted.some((encounter) => encounter.id === Store.activeId())) {
      await game.settings.set(MODULE_ID, SETTINGS.active, "");
      tracker?.render({ force: false });
      renderCinematicHud();
    }
    collapsedInfluenceFolders.delete(folder.id);
    await FolderStore.save(FolderStore.all().filter((entry) => entry.id !== folder.id));
    if (game.user.isGM) game.socket.emit(SOCKET, { action: "refresh" });
  });
}

function closeEncounterContextMenu() {
  document.getElementById("influence-encounter-context-menu")?.remove();
}

function showEncounterContextMenu(event, encounterId) {
  const encounter = Store.get(encounterId);
  if (!game.user.isGM || !encounter) return;
  closeEncounterContextMenu();
  const menu = document.createElement("nav");
  menu.id = "influence-encounter-context-menu";
  menu.className = "influence-context-menu";
  const isActive = encounterId === Store.activeId() && encounter.status === "active";
  const lifecycle = encounter.status === "paused"
    ? '<button type="button" data-context-action="resume"><i class="fa-solid fa-play"></i> Resume</button>'
    : isActive
      ? '<button type="button" data-context-action="pause"><i class="fa-solid fa-pause"></i> Pause</button>'
      : '<button type="button" data-context-action="activate"><i class="fa-solid fa-play"></i> Activate</button>';
  menu.innerHTML = `<button type="button" data-context-action="edit"><i class="fa-solid fa-pen"></i> Edit</button>${lifecycle}<button type="button" data-context-action="duplicate"><i class="fa-solid fa-copy"></i> Duplicate as New Draft</button><hr><button type="button" data-context-action="export"><i class="fa-solid fa-file-export"></i> Export Data</button><button type="button" data-context-action="import"><i class="fa-solid fa-file-import"></i> Import Data</button><hr><button type="button" data-context-action="delete"><i class="fa-solid fa-trash"></i> Delete</button>`;
  document.body.append(menu);
  const bounds = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(event.clientX, window.innerWidth - bounds.width - 8)}px`;
  menu.style.top = `${Math.min(event.clientY, window.innerHeight - bounds.height - 8)}px`;
  menu.querySelectorAll("[data-context-action]").forEach((button) => button.addEventListener("click", async () => {
    const action = button.dataset.contextAction;
    closeEncounterContextMenu();
    if (action === "edit") new EncounterEditor(Store.get(encounterId)).render({ force: true });
    if (action === "activate") await activateEncounter(encounterId);
    if (action === "pause") await pauseEncounter(encounterId);
    if (action === "resume") await resumeEncounter(encounterId);
    if (action === "duplicate") await duplicateEncounter(encounterId);
    if (action === "export") exportEncounterData(encounterId);
    if (action === "import") importEncounterData();
    if (action === "delete") await deleteEncounter(encounterId);
  }));
  setTimeout(() => {
    document.addEventListener("pointerdown", (pointerEvent) => {
      if (!menu.contains(pointerEvent.target)) closeEncounterContextMenu();
    }, { once: true });
    document.addEventListener("keydown", closeEncounterContextMenu, { once: true });
  }, 0);
}

async function activateEncounter(id) {
  const encounter = Store.get(id);
  if (!encounter) return;
  const carouselSceneToActivate = carouselScene(encounter);
  if (encounter.sceneCarousel?.mode === "scene" && carouselSceneToActivate && canvas.scene?.id !== carouselSceneToActivate.id) {
    const choice = await foundry.applications.api.DialogV2.wait({
      window: { title: "Activate Encounter Scene" },
      content: `<p><strong>${esc(encounter.name)}</strong> is tied to <strong>${esc(carouselSceneToActivate.name)}</strong>.</p><p>Activate that Scene and present the encounter through its Scene Carousel backdrops?</p>`,
      buttons: [
        { action: "activate", icon: "fa-solid fa-play", label: "Activate Scene", default: true },
        { action: "cancel", icon: "fa-solid fa-xmark", label: "Cancel" }
      ]
    });
    if (choice !== "activate") return;
    await carouselSceneToActivate.activate();
  }
  if (encounter.subsystemType === "starship" && encounter.status === "draft") {
    encounter.currentRound = 1;
    encounter.actorsActed = {};
    encounter.pendingChecks = [];
    encounter.starship.stage = "role-selection";
    encounter.starship.roleSelections = {};
    encounter.starship.actionSelections = {};
  }
  const startingDraftChase = encounter.subsystemType === "chase" && encounter.status === "draft";
  if (startingDraftChase) {
    const firstObstacle = encounter.npcs.find((obstacle) => Number(obstacle.points) < Number(obstacle.maximumPoints || 0)) ?? encounter.npcs[0];
    encounter.activeNpcId = firstObstacle?.id ?? "";
    encounter.currentRound = 1;
    encounter.opponentPosition = Math.min(Math.max(0, encounter.npcs.length - 1), encounter.subjectStartPosition);
    encounter.actorsActed = {};
    encounter.chaseOutcome = "";
  }
  if (encounter.subsystemType === "skill" && encounter.status === "draft") {
    encounter.currentRound = 1;
    encounter.skillPoints = 0;
    encounter.skillPointsByActor = {};
    encounter.skillWinnerActorId = "";
    encounter.skillOutcome = "";
    encounter.actorsActed = {};
    encounter.activeNpcId = encounter.npcs[0]?.id ?? "";
  }
  if (encounter.subsystemType === "infiltration" && encounter.status === "draft") {
    encounter.currentRound = 1;
    encounter.actorsActed = {};
    encounter.pendingChecks = [];
    encounter.infiltration.outcome = "";
    encounter.infiltration.awareness.thresholds.forEach((threshold) => { threshold.triggered = false; });
    encounter.infiltration.complications.forEach((complication) => { complication.triggered = false; complication.resolved = false; complication.runtimeObstacleId = ""; complication.assignedActorId = ""; });
    encounter.npcs = encounter.npcs.filter((npc) => !npc.infiltrationComplicationId);
    encounter.activeNpcId = encounter.npcs[0]?.id ?? "";
  }
  encounter.status = "active";
  encounter.endedAt = null;
  encounter.presentationVisible = true;
  encounter.resetState = {
    npcAvailability: Object.fromEntries((encounter.npcs ?? []).map((npc) => [npc.id, npc.availability])),
    starshipShips: encounter.subsystemType === "starship" ? deepClone(encounter.starship?.ships ?? {}) : null
  };
  await Store.setActive(id);
  await Store.save(encounter);
  await syncCarouselPresentation(encounter, { notify: true });
  renderTracker(true);
  renderInfluenceSidebar();
  renderCinematicHud();
  game.socket.emit(SOCKET, { action: "open-encounter", encounterId: id });
  // Let receiving clients finish their encounter refresh before the guidance cue.
  setTimeout(() => highlightEncounterControlForParticipants(encounter), 250);
}

async function pauseEncounter(id) {
  const encounter = Store.get(id);
  if (!encounter || encounter.status !== "active") return;
  snapshot(encounter, "pause");
  encounter.status = "paused";
  encounter.presentationVisible = false;
  await Store.setActive(id);
  await Store.save(encounter);
  await tracker?.close();
  renderInfluenceSidebar();
  renderCinematicHud();
  game.socket.emit(SOCKET, { action: "close-encounter", encounterId: id });
}

async function resumeEncounter(id) {
  const encounter = Store.get(id);
  if (!encounter || encounter.status !== "paused") return;
  snapshot(encounter, "resume");
  encounter.status = "active";
  encounter.endedAt = null;
  encounter.presentationVisible = true;
  await Store.setActive(id);
  await Store.save(encounter);
  renderTracker(true);
  renderInfluenceSidebar();
  renderCinematicHud();
  game.socket.emit(SOCKET, { action: "open-encounter", encounterId: id });
  setTimeout(() => highlightEncounterControlForParticipants(encounter), 250);
}

async function duplicateEncounter(id) {
  const source = Store.get(id);
  if (!source) return;
  const names = new Set(Object.values(Store.all()).map((entry) => String(entry.name).toLowerCase()));
  let name = `${source.name} (Copy)`;
  let copyNumber = 2;
  while (names.has(name.toLowerCase())) name = `${source.name} (Copy ${copyNumber++})`;
  const duplicate = deepClone(source);
  Object.assign(duplicate, {
    id: randomID(), name, status: "draft", currentPhase: 1, currentRound: 1, chaseOutcome: "", skillOutcome: "", skillWinnerActorId: "", points: 0, researchPoints: 0, skillPoints: 0, skillPointsByActor: {},
    opponentPosition: source.subsystemType === "chase" ? source.subjectStartPosition : source.opponentPosition,
    activeActorId: "", actorsActed: {}, phaseActions: {}, discoveries: {},
    activeEffects: ["chase", "skill"].includes(source.subsystemType) ? deepClone(source.activeEffects) : [], checkLog: [], pendingDiscoveries: [], pendingChecks: [], history: [], journalId: "", endedAt: null,
    presentationVisible: true, influenceRewardsManuallyRevealed: false
  });
  duplicate.npcs.forEach((npc) => {
    npc.points = 0;
    npc.researchByActor = {};
    npc.progressClockId = "";
    npc.infiltrationPointsByActor = {};
    npc.thresholds.forEach((threshold) => threshold.boons.forEach((boon) => {
      boon.remaining = boon.uses;
      boon.applied = false;
      boon.active = boon.activation === "automatic";
    }));
  });
  if (duplicate.subsystemType === "chase") {
    duplicate.activeNpcId = duplicate.npcs[0]?.id ?? "";
    duplicate.subjectStartPosition = Math.min(Math.max(0, duplicate.npcs.length - 1), Math.max(0, Number(source.subjectStartPosition) || 0));
    duplicate.opponentPosition = duplicate.subjectStartPosition;
    duplicate.activeEffects.forEach((effect) => effect.remaining = effect.uses);
  }
  if (duplicate.subsystemType === "starship") {
    duplicate.starship.stage = "role-selection";
    duplicate.starship.roleSelections = {};
    duplicate.starship.actionSelections = {};
  }
  if (duplicate.subsystemType === "infiltration") {
    duplicate.infiltration.awareness.points = 0;
    duplicate.infiltration.awareness.clock.clockId = "";
    duplicate.infiltration.awareness.thresholds.forEach((threshold) => { threshold.triggered = false; });
    duplicate.infiltration.complications.forEach((complication) => { complication.triggered = false; complication.resolved = false; complication.runtimeObstacleId = ""; complication.assignedActorId = ""; });
    duplicate.npcs = duplicate.npcs.filter((npc) => !npc.infiltrationComplicationId);
    duplicate.infiltration.outcome = "";
    duplicate.activeNpcId = duplicate.npcs[0]?.id ?? "";
  }
  duplicate.progressClock.clockId = "";
  await Store.save(duplicate);
  renderInfluenceSidebar();
  ui.notifications.info(`Created ${duplicate.name}.`);
}

function uniqueEncounterName(preferredName, suffix = "Imported") {
  const names = new Set(Object.values(Store.all()).map((entry) => String(entry.name).toLowerCase()));
  if (!names.has(preferredName.toLowerCase())) return preferredName;
  let name = `${preferredName} (${suffix})`;
  let number = 2;
  while (names.has(name.toLowerCase())) name = `${preferredName} (${suffix} ${number++})`;
  return name;
}

function exportEncounterData(id) {
  const encounter = Store.get(id);
  if (!encounter) return ui.notifications.error("That influence encounter no longer exists.");
  const exported = deepClone(encounter);
  exported.journalId = "";
  saveDataToFile(JSON.stringify({
    type: "influence-encounter",
    version: 1,
    encounter: exported
  }, null, 2), "application/json", `${encounter.name.slugify() || "influence-encounter"}.json`);
}

function importEncounterData() {
  if (!game.user.isGM) return;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const source = parsed?.type === "influence-encounter" ? parsed.encounter : parsed;
      if (!source || typeof source !== "object" || Array.isArray(source) || typeof source.name !== "string") {
        throw new Error("The selected file is not an Influence Encounter export.");
      }
      const imported = foundry.utils.mergeObject(deepClone(DEFAULT_ENCOUNTER), deepClone(source), {
        inplace: false, overwrite: true, insertKeys: true, insertValues: true
      });
      normalizeEncounterCollections(imported);
      Object.assign(imported, {
        id: randomID(), name: uniqueEncounterName(imported.name), status: "draft",
        currentPhase: 1, currentRound: 1, points: 0, researchPoints: 0, skillPoints: 0, skillPointsByActor: {},
        chaseOutcome: "", skillOutcome: "", skillWinnerActorId: "", participantIds: imported.subsystemType === "starship" ? imported.participantIds : null, activeActorId: "", actorsActed: {}, phaseActions: {},
        discoveries: {}, activeEffects: [], checkLog: [], history: [], journalId: "",
        endedAt: null, presentationVisible: true, influenceRewardsManuallyRevealed: false
      });
      if (imported.subsystemType === "starship") {
        imported.starship.stage = "role-selection";
        imported.starship.roleSelections = {};
        imported.starship.actionSelections = {};
        imported.starship.outcome = "";
      }
      imported.npcs.forEach((npc) => {
        npc.actorId = "";
        npc.points = 0;
        npc.thresholds.forEach((threshold) => threshold.boons.forEach((boon) => {
          boon.remaining = boon.uses;
          boon.applied = false;
          boon.active = boon.activation === "automatic";
        }));
      });
      await Store.save(imported);
      renderInfluenceSidebar();
      ui.notifications.info(`Imported ${imported.name}.`);
    } catch (error) {
      console.error(`${MODULE_ID} | Failed to import encounter`, error);
      ui.notifications.error(error.message || "Could not import that Influence Encounter file.");
    }
  }, { once: true });
  input.click();
}

async function deleteEncounter(id) {
  const encounter = Store.get(id);
  if (!encounter) return;
  const isActive = Store.activeId() === id;
  const confirmed = await DialogV2.confirm({
    window: { title: "Delete Influence Encounter" }, rejectClose: false,
    content: `<p>Delete <strong>${esc(encounter.name)}</strong>?</p><p>${isActive ? "The active encounter will be ended and published to its Journal before its definition is removed." : "This removes the encounter definition."} Its Journal record will remain available unless you delete that separately.</p>`
  });
  if (!confirmed) return;
  if (isActive) {
    encounter.status = "complete";
    encounter.endedAt = Date.now();
    encounter.presentationVisible = false;
    await Store.save(encounter);
  }
  await Store.remove(id);
  closeEncounterContextMenu();
  refreshTrackerForEncounterState({ reopen: false });
  renderInfluenceSidebar();
  renderCinematicHud();
  if (game.user.isGM) game.socket.emit(SOCKET, { action: "refresh" });
}

async function handleSidebarAction(event) {
  const action = event.currentTarget.dataset.action ?? event.currentTarget.dataset.influenceAction;
  if (action === "open-directory-encounter") return openSidebarEncounter(event.currentTarget.dataset.id);
  if (action === "toggle-folder" && game.user.isGM) {
    const folderId = event.currentTarget.dataset.folderId;
    if (!folderId) return;
    if (collapsedInfluenceFolders.has(folderId)) collapsedInfluenceFolders.delete(folderId);
    else collapsedInfluenceFolders.add(folderId);
    return renderInfluenceSidebar();
  }
  if (action === "new-encounter" && game.user.isGM) {
    event.stopPropagation?.();
    return openCreateEncounterDialog(event, event.currentTarget.dataset.folderId || "");
  }
  if (action === "new-folder" && game.user.isGM) return createEncounterFolder(event);
  if (action === "clear-search") {
    influenceSidebarSearch = "";
    renderInfluenceSidebar();
    return;
  }
  if (action === "open-encounter" && game.user.isGM) {
    const id = event.currentTarget.dataset.id;
    return id === Store.activeId() && Store.get(id)?.status === "active"
      ? renderTracker(true)
      : new EncounterEditor(Store.get(id)).render({ force: true });
  }
  if (action === "open") return renderTracker(true);
  if (action === "manage") return new EncounterManager().render({ force: true });
  const encounter = Store.get();
  if (!encounter) return;
  if (action === "select-participant" && !game.user.isGM) {
    const actor = game.actors.get(event.currentTarget.dataset.id);
    if (!encounterParticipants(encounter).some((participant) => participant.id === actor?.id) || !canUserControlActor(actor)) return ui.notifications.warn("You do not own that participating PC.");
    if (encounter.actorsActed?.[actor.id] && !manualEncounterMode(encounter)) return ui.notifications.info(`${actor.name} has already acted this ${["chase", "skill"].includes(encounter.subsystemType) ? "round" : encounter.subsystemType === "research" ? "research interval" : "phase"}.`);
    await setEncounterViewSelection(encounter, { actorId: actor.id });
    renderInfluenceSidebar();
    tracker?.render({ force: false });
    renderCinematicHud();
    return;
  }
  const selection = encounterViewSelection(encounter);
  if (["discovery", "influence", "research", "chase", "skill"].includes(action)) return requestCheck(encounter, action, selection.actorId, selection.npcId);
  if (action === "select-npc" && encounter.subsystemType === "chase") {
    const npc = encounter.npcs.find((entry) => entry.id === event.currentTarget.dataset.id);
    if (!chaseObstacleAvailable(encounter, npc) || !chaseObstacleVisible(encounter, npc)) return ui.notifications.info("That chase obstacle is not available.");
  }
  if (action === "select-npc" && !game.user.isGM) {
    if (orderedSkillEncounter(encounter) && event.currentTarget.dataset.id !== encounter.activeNpcId) return ui.notifications.info("The GM has not revealed that challenge yet.");
    await setEncounterViewSelection(encounter, { npcId: event.currentTarget.dataset.id });
    renderInfluenceSidebar();
    tracker?.render({ force: false });
    renderCinematicHud();
    return;
  }
  if (!game.user.isGM) return;
  if (action === "select-actor") encounter.activeActorId = event.currentTarget.dataset.id;
  else if (action === "select-npc") {
    if (orderedSkillEncounter(encounter) && event.currentTarget.dataset.id !== encounter.activeNpcId) return ui.notifications.info("Reveal the next challenge after the current one is complete.");
    encounter.activeNpcId = event.currentTarget.dataset.id;
  }
  else if (action === "toggle-presentation") encounter.presentationVisible = !encounter.presentationVisible;
  else if (action === "edit-npc") return editNpc(encounter, encounter.npcs.find((npc) => npc.id === event.currentTarget.dataset.id));
  else if (action === "remove-npc") {
    if (encounter.npcs.length <= 1) return ui.notifications.warn("An influence encounter must have at least one target.");
    encounter.npcs = encounter.npcs.filter((npc) => npc.id !== event.currentTarget.dataset.id);
    normalizeEncounterCollections(encounter);
  } else return;
  await Store.save(encounter);
}

async function editNpc(encounter, npc) {
  if (!npc) return;
  const content = document.createElement("div");
  content.innerHTML = `<div class="form-group"><label>Name</label><input name="name" value="${esc(npc.name)}"></div><div class="form-group"><label>Nickname</label><input name="nickname" value="${esc(npc.nickname)}" placeholder="Optional short display name"></div><div class="form-group"><label>Portrait</label><file-picker name="image" type="imagevideo" value="${esc(npc.image)}"></file-picker></div><label>Background<textarea name="background">${esc(npc.background)}</textarea></label><label>Appearance<textarea name="appearance">${esc(npc.appearance)}</textarea></label><label>Personality<textarea name="personality">${esc(npc.personality)}</textarea></label><p class="hint">Use Edit Encounter for this target's skills, traits, thresholds, and rewards.</p>`;
  new DialogV2({
    window: { title: "Configure Influence Target" }, content,
    buttons: [{ action: "save", default: true, icon: "fa-solid fa-save", label: "Save", callback: async (_event, button) => {
      const data = new foundry.applications.ux.FormDataExtended(button.form).object;
      npc.name = String(data.name ?? "").trim() || npc.name;
      npc.nickname = String(data.nickname ?? "").trim();
      npc.image = String(data.image ?? "").trim() || npc.image;
      for (const field of ["background", "appearance", "personality"]) npc[field] = String(data[field] ?? "").trim();
      await Store.save(encounter);
    } }, { action: "cancel", label: "Cancel" }]
  }).render({ force: true });
}

async function handleNpcDrop(event) {
  event.preventDefault();
  event.currentTarget.classList.remove("dragover");
  const actor = await actorFromDropEvent(event);
  if (!actor) return ui.notifications.warn("Drop an Actor or Token to add an influence target.");
  const encounter = Store.get();
  if (!encounter || encounter.npcs.some((npc) => npc.actorId === actor.id)) return;
  const npc = { id: randomID(), actorId: actor.id, name: actor.name, image: participantPortrait(actor) };
  encounter.npcs.push(npc);
  encounter.activeNpcId = npc.id;
  await Store.save(encounter);
  editNpc(encounter, npc);
}

class EncounterManager extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "influence-encounter-manager", classes: [MODULE_ID],
    position: { width: 760, height: 680 },
    window: { title: "Influence Encounter Manager", resizable: true },
    actions: Object.fromEntries(["new", "sample", "peace-sample", "research-sample", "chase-sample", "abeo-chase-sample", "edit", "activate", "pause", "resume", "delete", "export", "import"]
      .map((action) => [action, function(event, target) { return this._action(event, target); }]))
  };
  static PARTS = { manager: { template: `modules/${MODULE_ID}/templates/manager.hbs` } };
  async _prepareContext(options) { return { ...await super._prepareContext(options), encounters: Object.values(Store.all()).map(normalizeEncounterCollections), activeId: Store.activeId() }; }
  async _action(event, target = event.currentTarget) {
    const { action, id } = target.dataset;
    if (action === "new") return openCreateEncounterDialog(event);
    if (action === "sample") return new EncounterEditor(deepClone(LANEKAR)).render({ force: true });
    if (action === "peace-sample") return new EncounterEditor(deepClone(PEACE_TALKS)).render({ force: true });
    if (action === "research-sample") return new EncounterEditor(deepClone(RESEARCHING_THE_EIGHTH)).render({ force: true });
    if (action === "chase-sample") return new EncounterEditor(deepClone(WHERE_IS_THE_GOVERNOR)).render({ force: true });
    if (action === "abeo-chase-sample") return new EncounterEditor(deepClone(ABEO_MARKET_CHASE)).render({ force: true });
    if (action === "edit") return new EncounterEditor(Store.get(id)).render({ force: true });
    if (action === "activate") {
      await activateEncounter(id);
      this.render({ force: false });
    }
    if (action === "pause") { await pauseEncounter(id); this.render({ force: false }); }
    if (action === "resume") { await resumeEncounter(id); this.render({ force: false }); }
    if (action === "delete") { await deleteEncounter(id); this.render({ force: false }); }
    if (action === "export") exportEncounterData(id);
    if (action === "import") importEncounterData();
  }
}

class EncounterEditor extends HandlebarsApplicationMixin(ApplicationV2) {
  constructor(encounter, options = {}) {
    super(options);
    this.encounter = normalizeEncounterCollections(encounter);
    this._dirty = false;
    this._forceClose = false;
  }
  get title() { return `Encounter: ${this.encounter?.name || (this.encounter?.subsystemType === "research" ? "New Research Encounter" : this.encounter?.subsystemType === "chase" ? "New Chase" : this.encounter?.subsystemType === "skill" ? "New Skill Encounter" : this.encounter?.subsystemType === "infiltration" ? "New Infiltration" : this.encounter?.subsystemType === "starship" ? "New Cinematic Starship Encounter" : "New Influence Encounter")}`; }
  static DEFAULT_OPTIONS = {
    id: "influence-encounter-editor",
    tag: "form",
    classes: [MODULE_ID],
    position: { width: 860, height: 780 },
    window: { icon: "fa-solid fa-comments", resizable: true, contentClasses: ["standard-form", "influence-editor"] },
    form: { closeOnSubmit: false, handler: EncounterEditor.#onSubmit },
    actions: { add: EncounterEditor.#onAdd, remove: EncounterEditor.#onRemove, move: EncounterEditor.#onMove, parse: EncounterEditor.#onParse, parseChase: EncounterEditor.#onParseChase, rebalanceChase: EncounterEditor.#onRebalanceChase, dcReference: EncounterEditor.#onDcReference, unlink: EncounterEditor.#onUnlink }
  };
  static PARTS = {
    form: { template: `modules/${MODULE_ID}/templates/editor.hbs`, root: true, scrollable: [".content"] }
  };
  static TABS = {
    primary: {
      tabs: [
        { id: "basics", label: "Basics", icon: "fa-solid fa-image" },
        { id: "skills", label: "Skills", icon: "fa-solid fa-list-check" },
        { id: "traits", label: "Weakness & Strength", icon: "fa-solid fa-scale-balanced" },
        { id: "results", label: "Results & Boons", icon: "fa-solid fa-trophy" },
        { id: "starship", label: "Starship", icon: "fa-solid fa-shuttle-space" }
      ],
      initial: "basics"
    }
  };
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const isResearch = this.encounter.subsystemType === "research";
    const isInfluence = this.encounter.subsystemType === "influence";
    const isChase = this.encounter.subsystemType === "chase";
    const isSkill = this.encounter.subsystemType === "skill";
    const isInfiltration = this.encounter.subsystemType === "infiltration";
    const isStarship = this.encounter.subsystemType === "starship";
    const selected = new Set(Array.isArray(this.encounter.participantIds)
      ? this.encounter.participantIds
      : defaultPartyCharacters().map((actor) => actor.id));
    const characterActors = allCharacters().map((actor) => ({
      id: actor.id, name: actor.name, nickname: this.encounter.participantNicknames?.[actor.id] ?? "",
      image: participantPortrait(actor), selected: selected.has(actor.id)
    }));
    const shipsFolders = game.folders.filter((folder) => folder.type === "Actor" && folder.name.trim().toLowerCase() === "ships");
    const starshipActors = game.actors
      .filter((actor) => shipsFolders.some((folder) => actor.folder?.id === folder.id))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((actor) => ({ id: actor.id, name: actor.name, image: participantPortrait(actor) }));
    const encounterView = deepClone(this.encounter);
    if (isResearch) encounterView.npcs.forEach((source) => {
      source.researchParticipantRows = characterActors.filter((actor) => actor.selected).map((actor) => {
        const state = researchActorState(source, actor.id);
        return { ...actor, ...state };
      });
    });
    const tabs = this._prepareTabs("primary");
    if (isResearch) {
      delete tabs.traits;
      delete tabs.starship;
      tabs.results.label = "Discoveries";
      tabs.results.icon = "fa-solid fa-lightbulb";
    } else if (isChase || isSkill || isInfiltration) {
      tabs.traits.label = "Circumstances";
      tabs.traits.icon = "fa-solid fa-sliders";
      delete tabs.results;
      tabs.skills.label = (isChase || isInfiltration) ? "Overcome Checks" : "Skill Checks";
      delete tabs.starship;
    } else if (isStarship) {
      delete tabs.skills;
      delete tabs.traits;
      delete tabs.results;
      tabs.starship.label = "Ships, Roles & Activities";
    } else {
      delete tabs.starship;
    }
    const chasePositionOptions = Object.fromEntries(this.encounter.npcs.map((npc, index) => [index, `${index + 1} — ${targetDisplayName(npc)}`]));
    const carouselApi = sceneCarouselApi();
    const carouselScenes = game.scenes.contents
      .slice().sort((a, b) => a.name.localeCompare(b.name))
      .map((scene) => ({ id: scene.id, name: scene.name, active: scene.id === canvas.scene?.id }));
    const carouselSceneId = this.encounter.sceneCarousel.mode === "scene"
      ? this.encounter.sceneCarousel.sceneId
      : canvas.scene?.id;
    const carouselConfigScene = game.scenes.get(carouselSceneId);
    let carouselBackdrops = [];
    try { carouselBackdrops = carouselApi && carouselConfigScene ? carouselApi.getBackdrops(carouselConfigScene) : []; }
    catch (error) { console.warn(`${MODULE_ID} | Could not read Scene Carousel backdrops`, error); }
    const carouselBackdropChoices = {
      "": carouselApi ? (carouselConfigScene ? "Use the encounter fallback image" : "Choose a Scene with Scene Carousel backdrops") : "Scene Carousel is not active",
      ...Object.fromEntries(carouselBackdrops.map((backdrop, index) => [backdrop.id, `${index + 1} — ${backdrop.name || backdrop.group || "Backdrop"}`]))
    };
    return {
      ...context,
      encounter: encounterView,
      isResearch,
      isInfluence,
      isChase,
      isSkill,
      isInfiltration,
      isStarship,
      isBeatClock: isChase && this.encounter.chaseType === "beat-clock",
      individualSkillScoring: isSkill && this.encounter.skillScoringMode === "individual",
      goalBasedSkillEncounter: isSkill && this.encounter.skillVictoryMode === "goal",
      isChallenge: isChase || isSkill || isInfiltration,
      progressClockAvailable: !!progressClockDatabase(),
      progressClockSupported: !isSkill || (!orderedSkillEncounter(this.encounter) && this.encounter.skillScoringMode === "shared" && this.encounter.skillVictoryMode === "goal"),
      characterActors,
      starshipActors,
      starshipActorChoices: { "": shipsFolders.length ? "Choose an Actor from Ships…" : "No Actor folder named Ships found", ...Object.fromEntries(starshipActors.map((actor) => [actor.id, actor.name])) },
      starshipFallbackIcons: STARSHIP_FALLBACK_ICONS,
      friendlyStarshipKey: isStarship ? starshipShipKey(this.encounter.starship, "friendly") : "primorata",
      hostileStarshipKey: isStarship ? starshipShipKey(this.encounter.starship, "hostile") : "heart",
      friendlyStarship: isStarship ? starshipShip(this.encounter.starship, "friendly") : null,
      hostileStarship: isStarship ? starshipShip(this.encounter.starship, "hostile") : null,
      starshipShipStatModes: { explicit: "Show Explicit Ship Stats", vague: "Show Vague Ship Stats", hidden: "Hide Ship Stats" },
      starshipClockModes: { countup: "Count Up (0 to limit)", countdown: "Count Down (limit to 0)", points: "Points tracker (keeps increasing)" },
      starshipVictoryModes: { calculated: "Calculated", gm: "Manual — GM decides" },
      skillChoices: [...PF2E_SKILLS, ...(game.system.id === "sf2e" ? SF2E_SKILLS : []), ...((isChase || isSkill || isInfiltration) ? PF2E_SAVES : []), ...PF2E_LORE_SKILLS, ...Object.keys(LORE_CATEGORIES)],
      tabs,
      modifierTypes: { circumstance: "Circumstance", status: "Status", item: "Item", untyped: "Untyped" },
      traitModes: { roll: "Roll modifier", dc: "DC adjustment", narrative: "Narrative only" },
      circumstanceModes: { roll: "Roll modifier", dc: "DC adjustment" },
      boonModes: { roll: "Roll bonus", dc: "DC adjustment", narrative: "Narrative" },
      boonScopes: { both: "Both", discovery: "Discovery", influence: "Influence", external: "Outside this encounter" },
      rewardKinds: { modifier: "Mechanical modifier", ip: "IP adjustment", narrative: "Narrative reward" },
      rewardActivations: { automatic: "Automatic", manual: "GM applies" },
      availabilityOptions: { hidden: "Hidden", available: "Available", exhausted: "Exhausted" },
      researchActorAvailabilityOptions: { available: "Available", unavailable: "Unavailable", exhausted: "Exhausted" },
      intervalUnits: { minute: "Minutes", hour: "Hours", day: "Days" },
      chaseObstacleOrders: { ordered: "In order", any: "Any order — PCs choose" },
      chaseTypes: { "chase-down": "Chase Down", "run-away": "Run Away", "beat-clock": "Beat the Clock", competitive: "Competitive", custom: "Custom" },
      subjectTurnOrders: { before: "Before the party", after: "After the party" },
      skillScoringModes: { shared: "Shared party pool", individual: "Individual PC scores" },
      skillVictoryModes: { goal: "Reach a point goal", gm: "GM decides" },
      dcVisibilities: { exact: "Exact DCs", relative: "Relative difficulty", hidden: "Hidden" },
      victorySplashModes: { automatic: "Automatic when the chase is won", manual: "Manual GM trigger after victory" },
      chasePositionOptions,
      carouselActive: !!carouselApi,
      carouselScenes,
      carouselBackdropChoices,
      carouselConfigSceneName: carouselConfigScene?.name ?? "",
      carouselPhaseRows: isInfluence
        ? Array.from({ length: Math.max(1, Number(this.encounter.phases) || 1) }, (_, index) => ({ phase: index + 1, backdropId: this.encounter.sceneCarousel.phaseBackdrops[String(index + 1)] ?? "" }))
        : [],
      carouselTargetRows: encounterView.npcs.map((npc) => ({ id: npc.id, name: targetDisplayName(npc), backdropId: this.encounter.sceneCarousel.targetBackdrops[npc.id] ?? "" })),
      carouselTargetBackdropLabel: isChase ? "Chase Obstacle Backdrops"
        : isResearch ? "Research Source Backdrops"
          : isSkill ? "Skill Challenge Backdrops"
            : isInfiltration ? "Infiltration Obstacle Backdrops"
              : "Influence Target Backdrops",
      showCarouselTargetBackdrops: !isStarship && encounterView.npcs.length > 0,
      carouselObjectiveRows: (encounterView.infiltration?.objectives ?? []).map((objective) => ({ id: objective.id, name: objective.name, backdropId: this.encounter.sceneCarousel.objectiveBackdrops[objective.id] ?? "" })),
      carouselComplicationRows: (encounterView.infiltration?.complications ?? []).map((complication) => ({ id: complication.id, name: complication.name, backdropId: this.encounter.sceneCarousel.complicationBackdrops[complication.id] ?? "" })),
      infiltrationObjectiveChoices: Object.fromEntries(this.encounter.infiltration?.objectives?.map((objective) => [objective.id, objective.name]) ?? []),
      npcTargets: { ...((isChase || isSkill || isInfiltration) ? { "": (isChase || isInfiltration) ? "All obstacles" : "All challenges" } : {}), ...Object.fromEntries(this.encounter.npcs.map((npc) => [npc.id, targetDisplayName(npc)])) }
    };
  }
  async _onRender(context, options) {
    await super._onRender(context, options);
    this.element.addEventListener("input", () => { this._dirty = true; });
    this.element.addEventListener("change", () => { this._dirty = true; });
    this.element.querySelectorAll("[data-esoteric-lore-relevant]").forEach((input) => input.addEventListener("change", async () => {
      this._capture();
      const npc = this.encounter.npcs[Number(input.dataset.npcIndex)];
      if (!npc) return;
      npc.esotericLoreRelevant = input.checked;
      npc.esotericLoreMonsterHauntCurse = this.element.querySelector(`[name="npcs.${input.dataset.npcIndex}.esotericLoreMonsterHauntCurse"]`)?.checked ?? false;
      if (npc.esotericLoreRelevant) ensureEsotericLoreChecks(this.encounter, npc);
      this._dirty = true;
      await this.render({ force: true });
    }));
    for (const selector of ['[name="skillScoringMode"]', '[name="skillVictoryMode"]']) {
      this.element.querySelector(selector)?.addEventListener("change", async () => {
        this._capture();
        await this.render({ force: true });
      });
    }
    this.element.querySelector('[name="starship.countdown.mode"]')?.addEventListener("change", async (event) => {
      this._capture();
      const clock = this.encounter.starship.countdown;
      clock.value = event.currentTarget.value === "countdown" ? clock.limit : 0;
      this._dirty = true;
      await this.render({ force: true });
    });
    this.element.querySelectorAll('[name^="participantNicknames."]').forEach((input) => input.addEventListener("input", () => {
      this.encounter.participantNicknames[input.name.slice("participantNicknames.".length)] = input.value.trim();
    }));
    this.element.querySelectorAll('[name$=".nickname"]').forEach((input) => input.addEventListener("input", () => {
      const index = Number(input.name.match(/^npcs\.(\d+)\.nickname$/)?.[1]);
      if (Number.isInteger(index) && this.encounter.npcs[index]) this.encounter.npcs[index].nickname = input.value.trim();
    }));
    this.element.querySelectorAll("[data-starship-ship-picker]").forEach((picker) => picker.addEventListener("change", () => {
      const shipKey = picker.dataset.starshipShipPicker;
      const ship = this.encounter.starship?.ships?.[shipKey];
      const actor = game.actors.get(picker.value);
      if (!ship) return;
      if (!actor) {
        this._capture();
        ship.actorId = "";
        this._dirty = true;
        this.render({ force: true });
        return;
      }
      const otherShip = Object.entries(this.encounter.starship.ships).find(([key, entry]) => key !== shipKey && entry.actorId === actor.id);
      if (otherShip) {
        picker.value = ship.actorId || "";
        return ui.notifications.warn(`${actor.name} is already linked to the other combatant.`);
      }
      this._capture();
      ship.actorId = actor.id;
      ship.name = actor.name;
      ship.image = participantPortrait(actor);
      this._dirty = true;
      ui.notifications.info(`Linked ${actor.name} as this combatant. Encounter stats remain unchanged.`);
      this.render({ force: true });
    }));
    this.element.querySelector('[name="name"]')?.addEventListener("input", (event) => {
      const name = event.currentTarget.value.trim() || "New Influence Encounter";
      this.element.querySelector(".window-title").textContent = `Encounter: ${name}`;
    });
    for (const zone of this.element.querySelectorAll("[data-actor-drop]")) {
      zone.addEventListener("dragenter", (event) => { event.preventDefault(); zone.classList.add("dragover"); });
      zone.addEventListener("dragover", (event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; zone.classList.add("dragover"); });
      zone.addEventListener("dragleave", (event) => { if (!zone.contains(event.relatedTarget)) zone.classList.remove("dragover"); });
      zone.addEventListener("drop", (event) => this._onActorDrop(event, zone.dataset.actorDrop));
    }
    const refreshAutomaticDc = (row) => {
      const modified = row?.querySelector("[data-dc-modified]");
      const dcInput = row?.querySelector("[data-dc-input]");
      const labelInput = row?.querySelector("[data-skill-label]");
      if (!row || !dcInput || modified?.value === "true") return;
      const lore = row.querySelector('input[type="checkbox"][name$=".lore"]')?.checked || /\bLore$/i.test(labelInput?.value ?? "");
      dcInput.value = Math.max(0, levelBasedDC(this.element.querySelector('[name="level"]')?.value ?? this.encounter.level) - (lore ? 2 : 0));
    };
    this.element.querySelector('[name="level"]')?.addEventListener("input", () => {
      this.element.querySelectorAll(".skill-row").forEach(refreshAutomaticDc);
    });
    this.element.querySelectorAll("[data-research-actor-points]").forEach((input) => input.addEventListener("input", () => {
      const previous = Math.max(0, Number(input.dataset.previousValue) || 0);
      const current = Math.max(0, Number(input.value) || 0);
      const delta = current - previous;
      input.dataset.previousValue = String(current);
      if (!delta) return;
      const sourcePoints = this.element.querySelector(`[name="npcs.${input.dataset.sourceIndex}.points"]`);
      const encounterPoints = this.element.querySelector('[name="researchPoints"]');
      if (sourcePoints) sourcePoints.value = String(Math.max(0, Number(sourcePoints.value) + delta));
      if (encounterPoints) encounterPoints.value = String(Math.max(0, Number(encounterPoints.value) + delta));
    }));
    this.element.querySelector('[name="chaseType"]')?.addEventListener("change", async (event) => {
      this._capture();
      const order = this.element.querySelector('[name="subjectTurnOrder"]');
      if (order) order.value = event.currentTarget.value === "run-away" ? "after" : "before";
      if (event.currentTarget.value === "beat-clock" && !Number(this.encounter.roundLimit)) this.encounter.roundLimit = 3;
      this._dirty = true;
      await this.render({ force: true });
    });
    this.element.querySelectorAll("[data-dc-input]").forEach((input) => input.addEventListener("input", () => {
      const modified = input.closest(".skill-row")?.querySelector("[data-dc-modified]");
      if (modified) modified.value = "true";
    }));
    this.element.querySelectorAll("input[data-skill-label]").forEach((input) => {
      input.addEventListener("focus", () => { input.dataset.previousValue = input.value; });
      input.addEventListener("input", () => {
        const row = input.closest(".skill-row");
        const slugInput = row?.querySelector("input[data-skill-slug]");
        const loreInput = row?.querySelector('input[type="checkbox"][name$=".lore"]');
        if (slugInput) slugInput.value = skillSlug(input.value.replace(/\s*\*$/, ""));
        if (loreInput) {
          const value = input.value.trim();
          const knownNonLore = [...PF2E_SKILLS, ...PF2E_SAVES].some((choice) => choice.toLowerCase() === value.toLowerCase());
          if (/\bLore$/i.test(value) || Object.hasOwn(LORE_CATEGORIES, value)) loreInput.checked = true;
          else if (knownNonLore) loreInput.checked = false;
        }
        refreshAutomaticDc(row);
      });
      input.addEventListener("change", async () => {
        if (!LORE_CATEGORIES[input.value]) return;
        const previous = input.dataset.previousValue ?? "";
        const selected = await chooseLoreSpecialization(input.value);
        input.value = selected ?? previous;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    });
    this.element.querySelectorAll('input[type="checkbox"][name$=".lore"]').forEach((input) => input.addEventListener("change", () => refreshAutomaticDc(input.closest(".skill-row"))));
  }
  async _onActorDrop(event, destination) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    event.currentTarget.classList.remove("dragover");
    const dropped = await documentFromDropEvent(event);
    const actor = dropped?.documentName === "Token" ? dropped.actor : dropped?.documentName === "Actor" ? dropped : await actorFromDropEvent(event);
    const [dropType, dropIndex] = destination.split(":");
    if (!actor && !(dropType === "npc" && this.encounter.subsystemType === "research" && ["Item", "JournalEntry", "JournalEntryPage"].includes(dropped?.documentName))) return ui.notifications.warn(this.encounter.subsystemType === "research" ? "Drop an Actor, Item, Journal, or Journal page." : "Drop an Actor from the sidebar or a Token from the canvas.");
    this._capture();
    if (dropType === "chase-subject") {
      if (!actor) return ui.notifications.warn("Drop an Actor from the sidebar or a Token from the canvas.");
      // A chase subject is encounter-level presentation data, never an
      // obstacle link. Preserve every obstacle explicitly while updating it.
      const obstacles = deepClone(this.encounter.npcs);
      this.encounter.chaseSubject = { ...this.encounter.chaseSubject, actorId: actor.id, name: actor.name, image: participantPortrait(actor) };
      this.encounter.npcs = obstacles;
      this._dirty = true;
      ui.notifications.info(`Linked the chase subject to ${actor.name}.`);
      return this.render({ force: true });
    }
    if (dropType === "starship-ship") {
      const ship = this.encounter.starship?.ships?.[dropIndex];
      if (!ship || !actor) return ui.notifications.warn("Drop a starship Actor from the sidebar or a Token from the canvas.");
      const otherShip = Object.entries(this.encounter.starship.ships).find(([key, entry]) => key !== dropIndex && entry.actorId === actor.id);
      if (otherShip) return ui.notifications.warn(`${actor.name} is already linked to the other combatant.`);
      ship.actorId = actor.id;
      ship.name = actor.name;
      ship.image = participantPortrait(actor);
      this._dirty = true;
      ui.notifications.info(`Linked ${actor.name} as this combatant. Encounter stats remain unchanged.`);
      return this.render({ force: true });
    }
    if (dropType === "link-target") {
      const npc = this.encounter.npcs[Number(dropIndex)];
      if (!npc || !actor) return ui.notifications.warn("Drop an Actor from the sidebar or a Token from the canvas.");
      const research = this.encounter.subsystemType === "research";
      if (!research && this.encounter.npcs.some((entry) => entry !== npc && entry.actorId === actor.id)) return ui.notifications.warn(`${actor.name} is already linked to another influence target.`);
      npc.actorId = actor.id;
      if (research) npc.sourceUuid = actor.uuid;
      npc.name = actor.name;
      npc.image = participantPortrait(actor);
      this._dirty = true;
      ui.notifications.info(`Linked this ${research ? "research source" : "influence target"} to ${actor.name}. Its encounter mechanics were preserved.`);
      return this.render({ force: true });
    }
    if (dropType === "participant") {
      if (actor.type !== "character") return ui.notifications.warn(`${actor.name} is not a player character and cannot be added as a participant.`);
      this.encounter.participantIds ??= [];
      if (this.encounter.participantIds.includes(actor.id)) return ui.notifications.info(`${actor.name} is already participating.`);
      this._dirty = true;
      this.encounter.participantIds.push(actor.id);
      ui.notifications.info(`Added ${actor.name} as a participant.`);
    } else if (dropType === "npc") {
      if (!actor && this.encounter.subsystemType === "research") {
        const image = dropped.src || dropped.img || dropped.parent?.img || "icons/svg/book.svg";
        const created = { id: randomID(), actorId: "", sourceUuid: dropped.uuid, name: dropped.name || "Research Source", image, points: 0, maximumPoints: 4,
          availability: "available", requirements: "", researchInterval: "", awards: { criticalFailure: -1, failure: 0, success: 1, criticalSuccess: 2 },
          background: "", appearance: "", personality: "", cinematicBackgroundImage: "", discovery: [], influence: [], thresholds: [] };
        this.encounter.npcs.push(created);
        this.encounter.activeNpcId = created.id;
        this._dirty = true;
        ui.notifications.info(`Added ${created.name} as a research source.`);
        return this.render({ force: true });
      }
      if (this.encounter.npcs.some((npc) => npc.actorId === actor.id)) return ui.notifications.info(`${actor.name} is already an influence target.`);
      this._dirty = true;
      const research = this.encounter.subsystemType === "research";
      const created = { id: randomID(), actorId: actor.id, name: actor.name, image: participantPortrait(actor), points: 0,
        maximumPoints: research ? 4 : 0, availability: "available", requirements: "", researchInterval: "", awards: { criticalFailure: -1, failure: 0, success: 1, criticalSuccess: 2 },
        background: "", appearance: "", personality: "", cinematicBackgroundImage: "", discovery: deepClone(DEFAULT_ENCOUNTER.discovery.slice(0, 2)), influence: [], thresholds: [],
        weakness: { label: "Weakness", description: "", value: 0, type: "circumstance", mode: "roll" },
        strength: { label: "Resistance", description: "", value: 0, type: "circumstance", mode: "roll" } };
      const placeholder = this.encounter.npcs.length === 1 && isGeneratedPlaceholderNpc(this.encounter, this.encounter.npcs[0]);
      if (!research) created.discovery.forEach((skill) => { if (!skill.dcModified) skill.dc = automaticSkillDC(this.encounter, skill); });
      if (placeholder) this.encounter.npcs[0] = created;
      else this.encounter.npcs.push(created);
      this.encounter.activeNpcId = created.id;
      this.encounter.encounterType = this.encounter.npcs.length > 1 ? "multiple" : "single";
      ui.notifications.info(`Added ${actor.name} as a ${research ? "research source" : "influence target"}.`);
    } else return;
    await this.render({ force: true });
  }
  _mergeFormData(formData) {
    const expanded = foundry.utils.expandObject(formData);
    const npcUpdates = indexedArray(expanded.npcs);
    const thresholdUpdates = indexedArray(expanded.researchThresholds);
    const effectUpdates = indexedArray(expanded.activeEffects);
    // Activities carry system behavior beyond the editable fields (difficulty,
    // damage, shield interaction, etc.). Merge the form's edits into the saved
    // role/activity objects so Save Changes does not erase that metadata.
    const starshipRoleUpdates = indexedArray(expanded.starship?.roles);
    delete expanded.npcs;
    delete expanded.researchThresholds;
    delete expanded.activeEffects;
    if (expanded.starship) delete expanded.starship.roles;
    foundry.utils.mergeObject(this.encounter, expanded, { inplace: true, overwrite: true });
    npcUpdates.forEach((update, index) => {
      const existing = this.encounter.npcs[index];
      if (existing) foundry.utils.mergeObject(existing, update, { inplace: true, overwrite: true });
    });
    thresholdUpdates.forEach((update, index) => {
      const existing = this.encounter.researchThresholds[index];
      if (existing) foundry.utils.mergeObject(existing, update, { inplace: true, overwrite: true });
    });
    effectUpdates.forEach((update, index) => {
      const existing = this.encounter.activeEffects[index];
      if (existing) foundry.utils.mergeObject(existing, update, { inplace: true, overwrite: true });
    });
    starshipRoleUpdates.forEach((update, roleIndex) => {
      const existing = this.encounter.starship?.roles?.[roleIndex];
      if (!existing) return;
      const activityUpdates = indexedArray(update.activities);
      delete update.activities;
      foundry.utils.mergeObject(existing, update, { inplace: true, overwrite: true });
      activityUpdates.forEach((activityUpdate, activityIndex) => {
        const activity = existing.activities?.[activityIndex];
        if (activity) foundry.utils.mergeObject(activity, activityUpdate, { inplace: true, overwrite: true });
      });
    });
  }
  _capture(formData = new foundry.applications.ux.FormDataExtended(this.element).object) {
    this._mergeFormData(formData);
    normalizeEncounterCollections(this.encounter);
    this.encounter.publicPoints = this.element.querySelector('[name="publicPoints"]')?.checked ?? false;
    this.encounter.progressClock.enabled = this.element.querySelector('[name="progressClock.enabled"]')?.checked ?? false;
    this.encounter.promptAdvanceWhenAllActed = this.element.querySelector('[name="promptAdvanceWhenAllActed"]')?.checked ?? false;
    this.encounter.showResearchSkills = this.element.querySelector('[name="showResearchSkills"]')?.checked ?? this.encounter.showResearchSkills;
    this.encounter.revealInfluenceRewardsDuringEncounter = this.element.querySelector('[name="revealInfluenceRewardsDuringEncounter"]')?.checked ?? this.encounter.revealInfluenceRewardsDuringEncounter;
    this.encounter.participantIds = [...this.element.querySelectorAll('[name="partyParticipant"]:checked')].map((input) => input.value);
    for (const input of this.element.querySelectorAll('[name^="participantNicknames."]')) {
      this.encounter.participantNicknames[input.name.slice("participantNicknames.".length)] = input.value.trim();
    }
    this.encounter.npcs.forEach((npc, npcIndex) => {
      npc.nickname = this.element.querySelector(`[name="npcs.${npcIndex}.nickname"]`)?.value.trim() ?? "";
      npc.esotericLoreRelevant = this.element.querySelector(`[name="npcs.${npcIndex}.esotericLoreRelevant"]`)?.checked ?? false;
      npc.esotericLoreMonsterHauntCurse = this.element.querySelector(`[name="npcs.${npcIndex}.esotericLoreMonsterHauntCurse"]`)?.checked ?? false;
      npc.discovery.forEach((skill, skillIndex) => skill.secret = this.element.querySelector(`[name="npcs.${npcIndex}.discovery.${skillIndex}.secret"]`)?.checked ?? false);
      npc.influence.forEach((skill, skillIndex) => skill.lore = this.element.querySelector(`[name="npcs.${npcIndex}.influence.${skillIndex}.lore"]`)?.checked ?? false);
      npc.thresholds.forEach((threshold, thresholdIndex) => threshold.boons.forEach((boon, boonIndex) => {
        boon.playerVisible = this.element.querySelector(`[name="npcs.${npcIndex}.thresholds.${thresholdIndex}.boons.${boonIndex}.playerVisible"]`)?.checked ?? false;
      }));
    });
  }
  static async #onAdd(_event, target) {
    this._dirty = true;
    this._capture();
    this._add(target.dataset.type);
    await this.render({ force: true });
  }
  static async #onRemove(_event, target) {
    this._capture();
    if (this._remove(target.dataset.type, Number(target.dataset.index)) === false) return;
    this._dirty = true;
    await this.render({ force: true });
  }
  static async #onMove(_event, target) {
    this._capture();
    const index = Number(target.dataset.index);
    const destination = index + Number(target.dataset.direction);
    if (!Number.isInteger(index) || destination < 0 || destination >= this.encounter.npcs.length) return;
    const [moved] = this.encounter.npcs.splice(index, 1);
    this.encounter.npcs.splice(destination, 0, moved);
    this._dirty = true;
    await this.render({ force: true });
  }
  static async #onParse(_event, target) {
    this._capture();
    const npcIndex = Number(target.dataset.npcIndex);
    const npc = this.encounter.npcs[npcIndex];
    const source = this.element.querySelector(`[data-parser-source="${npcIndex}"]`)?.value?.trim();
    const type = this.encounter.subsystemType;
    if (!npc || !source) return ui.notifications.warn(`Paste the ${type === "research" ? "source's research" : type === "skill" ? "challenge" : "NPC's influence"} text before parsing.`);
    const found = type === "research" ? parseResearchSource(source, npc) : type === "skill" ? parseSkillChallenge(source, npc) : parseInfluenceSource(source, npc);
    if (!found.length) return ui.notifications.warn("No recognizable sections were found.");
    this._dirty = true;
    ui.notifications.info(`Parsed ${npc.name}: ${found.join(", ")}. Review the generated fields before saving.`);
    await this.render({ force: true });
  }
  static async #onParseChase() {
    this._capture();
    const source = this.element.querySelector("[data-chase-parser-source]")?.value?.trim();
    if (!source) return ui.notifications.warn("Paste one or more published obstacle blocks before parsing.");
    const parsed = parseChaseObstacles(source);
    if (!parsed.obstacles.length) return ui.notifications.warn("No recognizable chase obstacles were found. Include each OBSTACLE heading, Chase Points, and Overcome DCs.");
    this.encounter.npcs = parsed.obstacles;
    this.encounter.phases = parsed.obstacles.length;
    this.encounter.activeNpcId = parsed.obstacles[0].id;
    if (parsed.level) this.encounter.level = parsed.level;
    this._dirty = true;
    ui.notifications.info(`Parsed ${parsed.obstacles.length} chase obstacle(s). Review the generated fields before saving.`);
    await this.render({ force: true });
  }
  static async #onRebalanceChase() {
    this._capture();
    const participants = Array.isArray(this.encounter.participantIds) ? this.encounter.participantIds.length : defaultPartyCharacters().length;
    for (const obstacle of this.encounter.npcs) obstacle.maximumPoints = balancedChasePoints(obstacle.baseMaximumPoints, participants, this.encounter.chaseDesignedPartySize);
    this._dirty = true;
    ui.notifications.info(`Rebalanced all obstacles for ${participants || 1} participating PC${participants === 1 ? "" : "s"}.`);
    await this.render({ force: true });
  }
  static async #onDcReference() {
    this._capture();
    const standard = levelBasedDC(this.encounter.level);
    const adjustments = [["Incredibly Easy", -10], ["Very Easy", -5], ["Easy", -2], ["Standard", 0], ["Hard", 2], ["Very Hard", 5], ["Incredibly Hard", 10]];
    const cells = adjustments.map(([label, adjustment]) => `<tr><th>${label}</th><td>${standard + adjustment}</td><td>${signed(adjustment)}</td></tr>`).join("");
    new DialogV2({ window: { title: `Level ${this.encounter.level} DC Reference` }, content: `<table class="dc-reference-grid"><thead><tr><th>Difficulty</th><th>DC</th><th>Adjustment</th></tr></thead><tbody>${cells}</tbody></table>`, buttons: [{ action: "close", label: "Close", default: true }] }).render({ force: true });
  }
  static async #onUnlink(_event, target) {
    this._capture();
    const npc = this.encounter.npcs[Number(target.dataset.index)];
    if (!npc?.actorId) return;
    npc.actorId = "";
    this._dirty = true;
    ui.notifications.info(`${npc.name} is no longer linked to a Foundry Actor. Its current name and portrait were retained.`);
    await this.render({ force: true });
  }
  _add(type) {
    const [kind, npcIndex, thresholdIndex] = type.split(":");
    const npc = this.encounter.npcs[Number(npcIndex)];
    if (kind === "npc") {
      const research = this.encounter.subsystemType === "research";
      const chase = this.encounter.subsystemType === "chase";
      const skillEncounter = this.encounter.subsystemType === "skill";
      const infiltration = this.encounter.subsystemType === "infiltration";
      const firstChaseObstacle = chase && this.encounter.npcs.length === 0;
      const created = { id: randomID(), name: research ? "New Research Source" : (chase || infiltration) ? "New Obstacle" : skillEncounter ? "New Challenge" : "New Influence Target", image: DEFAULT_CHALLENGE_IMAGE, actorId: "", points: 0,
        baseMaximumPoints: chase ? 3 : 0, maximumPoints: research ? 4 : (chase || infiltration) ? 2 : 0, availability: "available", requirements: "", researchInterval: "", awards: { criticalFailure: -1, failure: 0, success: 1, criticalSuccess: 2 },
        background: "", appearance: "", personality: "", discovery: (chase || skillEncounter || infiltration) ? [] : deepClone(DEFAULT_ENCOUNTER.discovery.slice(0, 2)), influence: [], thresholds: [],
        weakness: { label: "Weakness", description: "", value: 0, type: "circumstance", mode: "dc" },
        strength: { label: "Resistance", description: "", value: 0, type: "circumstance", mode: "dc" } };
      if (skillEncounter) Object.assign(created, { completionMode: "all-success", designatedActorId: "", failureConsequence: "", completed: false, skillProgress: { successes: {}, failures: {} } });
      if (infiltration) Object.assign(created, { infiltrationObjectiveId: this.encounter.infiltration.objectives[0]?.id ?? "", infiltrationScope: "group", infiltrationPointsByActor: {}, infiltrationNarrativeOnly: false });
      if (!research && !chase && !skillEncounter) created.discovery.forEach((skill) => { if (!skill.dcModified) skill.dc = automaticSkillDC(this.encounter, skill); });
      this.encounter.npcs.push(created);
      if (!chase || firstChaseObstacle) this.encounter.activeNpcId = created.id;
    }
    if (kind === "infiltration-objective") {
      this.encounter.infiltration.objectives.push({ id: randomID(), name: `Objective ${this.encounter.infiltration.objectives.length + 1}`, description: "", image: DEFAULT_CHALLENGE_IMAGE, visibleToPlayers: false, completionMode: "all", requiredObstacleCount: 1 });
    }
    if (kind === "infiltration-threshold") {
      this.encounter.infiltration.awareness.thresholds.push({ id: randomID(), points: 0, label: "New Awareness Threshold", description: "", complicationId: "", triggered: false });
    }
    if (kind === "infiltration-complication") {
      this.encounter.infiltration.complications.push({ id: randomID(), name: "New Complication", description: "", image: DEFAULT_CHALLENGE_IMAGE, trigger: "manual", awarenessPoints: 0, scope: "party", resolution: "blocking", points: 1, checks: [], triggered: false, resolved: false });
    }
    if (kind === "infiltration-complication-check") {
      const complication = this.encounter.infiltration.complications[Number(npcIndex)];
      complication?.checks.push({ id: randomID(), slug: "", label: "", description: "", dc: automaticSkillDC(this.encounter), dcModified: false, lore: false });
    }
    if (kind === "discovery" && npc) npc.discovery.push({ id: randomID(), slug: "", label: "", description: "", dc: automaticSkillDC(this.encounter), dcModified: false, lore: false, secret: false });
    if (kind === "influence" && npc) npc.influence.push({ id: randomID(), slug: "", label: "", description: "", dc: automaticSkillDC(this.encounter), dcModified: false, lore: false });
    if (kind === "threshold" && npc) npc.thresholds.push({ id: randomID(), points: 0, label: "", text: "", boons: [] });
    if (kind === "boon" && npc) npc.thresholds[Number(thresholdIndex)]?.boons.push({ id: randomID(), kind: "narrative", label: "New Reward", description: "", value: 0, type: "circumstance", mode: "narrative", scope: "both", skills: [], uses: 0, remaining: 0, activation: "automatic", active: true, applied: false, targetNpcId: npc.id, playerVisible: true });
    if (kind === "research-threshold") this.encounter.researchThresholds.push({ id: randomID(), points: 0, label: "New Discovery", text: "", boons: [] });
    if (kind === "circumstance") this.encounter.activeEffects.push({ id: randomID(), kind: "modifier", label: "New Circumstance", description: "", value: 1, type: "circumstance", mode: "roll", scope: this.encounter.subsystemType, targetNpcId: "", skills: [], uses: 999, remaining: 999, activation: "manual" });
  }
  _remove(type, index) {
    const [kind, npcIndex, thresholdIndex] = type.split(":");
    const npc = this.encounter.npcs[Number(npcIndex)];
    if (kind === "npc") {
      if (this.encounter.npcs.length <= 1 && this.encounter.subsystemType !== "research") {
        ui.notifications.warn(this.encounter.subsystemType === "skill" ? "A skill encounter must have at least one challenge." : "An influence encounter must have at least one target.");
        return false;
      }
      this.encounter.npcs.splice(index, 1);
      normalizeEncounterCollections(this.encounter);
    }
    if (kind === "infiltration-objective") this.encounter.infiltration.objectives.splice(index, 1);
    if (kind === "infiltration-threshold") this.encounter.infiltration.awareness.thresholds.splice(index, 1);
    if (kind === "infiltration-complication") this.encounter.infiltration.complications.splice(index, 1);
    if (kind === "infiltration-complication-check") this.encounter.infiltration.complications[Number(npcIndex)]?.checks.splice(index, 1);
    if (kind === "discovery" && npc) npc.discovery.splice(index, 1);
    if (kind === "influence" && npc) npc.influence.splice(index, 1);
    if (kind === "threshold" && npc) npc.thresholds.splice(index, 1);
    if (kind === "boon" && npc) npc.thresholds[Number(thresholdIndex)]?.boons.splice(index, 1);
    if (kind === "research-threshold") this.encounter.researchThresholds.splice(index, 1);
    if (kind === "circumstance") this.encounter.activeEffects.splice(index, 1);
    return true;
  }
  static async #onSubmit(_event, _form, formData) {
    if (await this._save(formData.object) !== false) await this.render({ force: true });
  }
  async _save(formData) {
    try {
      const priorActiveState = this.encounter.id ? Store.get(this.encounter.id) : null;
      const priorStarshipOutcome = this.encounter.starship?.outcome || "";
      this._mergeFormData(formData);
      normalizeEncounterCollections(this.encounter);
      if (this.encounter.subsystemType === "starship") updateStarshipCalculatedOutcome(this.encounter);
      this.encounter.publicPoints = this.element.querySelector('[name="publicPoints"]')?.checked ?? false;
      this.encounter.progressClock.enabled = this.element.querySelector('[name="progressClock.enabled"]')?.checked ?? false;
      if (this.encounter.subsystemType === "infiltration") {
        this.encounter.infiltration.awareness.clock.enabled = this.element.querySelector('[name="infiltration.awareness.clock.enabled"]')?.checked ?? false;
        this.encounter.infiltration.awareness.uncapped = this.element.querySelector('[name="infiltration.awareness.uncapped"]')?.checked ?? false;
        this.encounter.infiltration.advanceWorldTime = this.element.querySelector('[name="infiltration.advanceWorldTime"]')?.checked ?? false;
        this.encounter.infiltration.hideFutureObstacles = this.element.querySelector('[name="infiltration.hideFutureObstacles"]')?.checked ?? true;
      }
      this.encounter.promptAdvanceWhenAllActed = this.element.querySelector('[name="promptAdvanceWhenAllActed"]')?.checked ?? false;
      this.encounter.researchAdvanceWorldTime = this.element.querySelector('[name="researchAdvanceWorldTime"]')?.checked ?? false;
      this.encounter.orderedChallenges = this.element.querySelector('[name="orderedChallenges"]')?.checked ?? false;
      this.encounter.showResearchSkills = this.element.querySelector('[name="showResearchSkills"]')?.checked ?? this.encounter.showResearchSkills;
      this.encounter.revealInfluenceRewardsDuringEncounter = this.element.querySelector('[name="revealInfluenceRewardsDuringEncounter"]')?.checked ?? this.encounter.revealInfluenceRewardsDuringEncounter;
      this.encounter.participantIds = [...this.element.querySelectorAll('[name="partyParticipant"]:checked')].map((input) => input.value);
      for (const input of this.element.querySelectorAll('[name^="participantNicknames."]')) {
        this.encounter.participantNicknames[input.name.slice("participantNicknames.".length)] = input.value.trim();
      }
      this.encounter.id ||= randomID();
      this.encounter.phases = Number(this.encounter.phases) || 4;
      if (!this.encounter.npcs.length && this.encounter.subsystemType !== "starship") {
        ui.notifications.warn(`Add at least one ${this.encounter.subsystemType === "research" ? "Research Source" : ["chase", "infiltration"].includes(this.encounter.subsystemType) ? "Obstacle" : this.encounter.subsystemType === "skill" ? "Challenge" : "Influence Target"} before saving this encounter.`);
        return false;
      }
      if (this.encounter.subsystemType === "chase" && this.encounter.status === "draft") {
        this.encounter.opponentPosition = this.encounter.subjectStartPosition;
      }
      this.encounter.npcs.forEach((npc, npcIndex) => {
        npc.nickname = this.element.querySelector(`[name="npcs.${npcIndex}.nickname"]`)?.value.trim() ?? "";
        npc.esotericLoreRelevant = this.element.querySelector(`[name="npcs.${npcIndex}.esotericLoreRelevant"]`)?.checked ?? false;
        npc.esotericLoreMonsterHauntCurse = this.element.querySelector(`[name="npcs.${npcIndex}.esotericLoreMonsterHauntCurse"]`)?.checked ?? false;
        npc.points = Math.max(0, Number(npc.points) || 0);
        npc.maximumPoints = Math.max(0, Number(npc.maximumPoints) || 0);
        if (this.encounter.subsystemType === "skill") {
          npc.completionMode = this.element.querySelector(`[name="npcs.${npcIndex}.completionMode"]`)?.value === "designated-success" ? "designated-success" : "all-success";
          npc.failureConsequence = this.element.querySelector(`[name="npcs.${npcIndex}.failureConsequence"]`)?.value.trim() ?? "";
        }
        for (const key of ["criticalFailure", "failure", "success", "criticalSuccess"]) npc.awards[key] = Number(npc.awards[key]) || 0;
        npc.discovery.forEach((skill, skillIndex) => { skill.dc = Number(skill.dc); skill.secret = this.element.querySelector(`[name="npcs.${npcIndex}.discovery.${skillIndex}.secret"]`)?.checked ?? false; });
        npc.influence.forEach((skill, skillIndex) => { skill.dc = Number(skill.dc); skill.lore = this.element.querySelector(`[name="npcs.${npcIndex}.influence.${skillIndex}.lore"]`)?.checked ?? false; });
        npc.weakness.value = Number(npc.weakness.value) || 0;
        npc.strength.value = Number(npc.strength.value) || 0;
        npc.thresholds.forEach((threshold, thresholdIndex) => {
          threshold.points = Number(threshold.points) || 0;
          threshold.boons.forEach((boon, boonIndex) => {
            boon.value = Number(boon.value) || 0;
            boon.uses = Math.max(0, Number(boon.uses) || 0);
            boon.remaining = Math.min(boon.uses, Number(boon.remaining ?? boon.uses));
            boon.skills = typeof boon.skills === "string" ? boon.skills.split(",").map((skill) => skill.trim()).filter(Boolean) : boon.skills;
            boon.playerVisible = this.element.querySelector(`[name="npcs.${npcIndex}.thresholds.${thresholdIndex}.boons.${boonIndex}.playerVisible"]`)?.checked ?? false;
          });
        });
      });
      this.encounter.researchPoints = Math.max(0, Number(this.encounter.researchPoints) || 0);
      this.encounter.researchInterval.value = Math.max(1, Number(this.encounter.researchInterval.value) || 1);
      if (priorActiveState?.status === "active") {
        snapshot(priorActiveState, "Edit active encounter");
        this.encounter.history = priorActiveState.history;
      }
      this.encounter.researchThresholds.forEach((threshold) => threshold.points = Math.max(0, Number(threshold.points) || 0));
      this.encounter.activeEffects.forEach((effect) => {
        effect.value = Number(effect.value) || 0;
        effect.skills = typeof effect.skills === "string" ? effect.skills.split(",").map((skill) => skillSlug(skill)).filter(Boolean) : effect.skills;
      });
      this.encounter.backgroundBlur = Math.max(0, Math.min(20, Number(this.encounter.backgroundBlur) || 0));
      this.encounter.obscureFutureObstacles = this.element.querySelector('[name="obscureFutureObstacles"]')?.checked ?? false;
      await Store.save(this.encounter);
      if (this.encounter.subsystemType === "starship") await announceStarshipOutcome(this.encounter, priorStarshipOutcome);
      this._dirty = false;
      ui.notifications.info(`${this.encounter.name} saved.`);
      return true;
    } catch (error) {
      console.error(`${MODULE_ID} | Failed to save encounter`, error);
      ui.notifications.error(`Could not save ${this.encounter.name}. See the console for details.`);
      throw error;
    }
  }
  async close(options = {}) {
    if (this._forceClose || !this._dirty) return super.close(options);
    const choice = await DialogV2.wait({
      window: { title: "Unsaved Encounter Changes" }, rejectClose: false,
      content: `<p>You have unsaved changes to <strong>${esc(this.encounter.name)}</strong>. Closing without saving will discard them.</p>`,
      buttons: [
        { action: "save", icon: "fa-solid fa-floppy-disk", label: "Save and Close" },
        { action: "cancel", icon: "fa-solid fa-xmark", label: "Cancel", default: true },
        { action: "discard", icon: "fa-solid fa-trash", label: "Close Without Saving" }
      ]
    });
    if (!choice || choice === "cancel") return this;
    if (choice === "save") {
      const formData = new foundry.applications.ux.FormDataExtended(this.element).object;
      if (await this._save(formData) === false) return this;
    }
    this._forceClose = true;
    return super.close(options);
  }
}

async function requestStarshipRole(encounter, actorId, roleId, { unclaim = false } = {}) {
  const actor = game.actors.get(actorId);
  if (!actor) return ui.notifications.warn("Choose a participating PC first.");
  if (!game.user.isGM && !canUserControlActor(actor)) return ui.notifications.warn(`You must be an Owner of ${actor.name} to claim a crew role.`);
  const payload = { action: "starship-role", encounterId: encounter.id, actorId, roleId, userId: game.user.id, unclaim };
  if (game.user.isGM) return assignStarshipRole(payload);
  game.socket.emit(SOCKET, payload);
}

async function assignStarshipRole(payload) {
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;
  const encounter = Store.get(payload.encounterId);
  const actor = game.actors.get(payload.actorId);
  const role = starshipRole(encounter, payload.roleId);
  if (!encounter || encounter.subsystemType !== "starship" || encounter.status !== "active" || encounter.starship.stage !== "role-selection" || !actor || !role) return;
  const user = game.users.get(payload.userId);
  if (!user?.isGM && !canUserControlActor(actor, user)) return;
  if (!encounterParticipants(encounter).some((participant) => participant.id === actor.id)) return;
  if (payload.unclaim) {
    if (encounter.starship.roleSelections[actor.id] !== role.id) return;
    snapshot(encounter, `${participantDisplayName(encounter, actor)} unclaims ${role.label}`);
    delete encounter.starship.roleSelections[actor.id];
    delete encounter.starship.actionSelections[actor.id];
    await Store.save(encounter);
    tracker?.render({ force: true });
    game.socket.emit(SOCKET, { action: "refresh" });
    return;
  }
  const occupied = Object.entries(encounter.starship.roleSelections).filter(([assignedActorId, assignedRoleId]) => assignedActorId !== actor.id && assignedRoleId === role.id).length;
  if (occupied >= role.capacity) {
    game.socket.emit(SOCKET, { action: "check-request-status", userId: payload.userId, message: `${role.label} has no open seats.` });
    return;
  }
  snapshot(encounter, `${participantDisplayName(encounter, actor)} claims ${role.label}`);
  encounter.starship.roleSelections[actor.id] = role.id;
  encounter.starship.actionSelections[actor.id] = {};
  await Store.save(encounter);
  tracker?.render({ force: true });
  game.socket.emit(SOCKET, { action: "refresh" });
}

async function setStarshipActionSelection(encounter, actorId, activityId, skillSlug = "", { proposed = false } = {}) {
  const actor = game.actors.get(actorId);
  const roleId = encounter?.starship?.roleSelections?.[actorId];
  const activity = starshipActivityFor(encounter, roleId, activityId);
  if (!actor || !activity || encounter?.starship?.stage !== "actions") return;
  if (!game.user.isGM && !canUserControlActor(actor)) return;
  const selectedSkill = skillSlug || starshipActivityChoices(actor, activity)[0]?.slug || "";
  const payload = { action: "starship-action-selection", encounterId: encounter.id, actorId, activityId, skillSlug: selectedSkill, proposed, userId: game.user.id };
  if (game.user.isGM) return saveStarshipActionSelection(payload);
  await setEncounterViewSelection(encounter, {
    starshipActionId: activity.id,
    starshipSkillSlug: selectedSkill, starshipProposed: proposed,
    starshipRound: Number(encounter.currentRound)
  });
  tracker?.render({ force: true });
  game.socket.emit(SOCKET, payload);
}

async function saveStarshipActionSelection(payload) {
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;
  const encounter = Store.get(payload.encounterId);
  const actor = game.actors.get(payload.actorId);
  const roleId = encounter?.starship?.roleSelections?.[payload.actorId];
  const activity = starshipActivityFor(encounter, roleId, payload.activityId);
  const user = game.users.get(payload.userId);
  if (!encounter || encounter.subsystemType !== "starship" || encounter.starship.stage !== "actions" || !actor || !activity || (!user?.isGM && !canUserControlActor(actor, user))) return;
  const skill = starshipSelectedSkill(actor, activity, payload);
  if (!skill) return;
  encounter.starship.actionSelections[actor.id] = { activityId: activity.id, skillSlug: skill.slug, skillLabel: skill.label, proposed: !!payload.proposed };
  await Store.save(encounter);
  tracker?.render({ force: true });
  game.socket.emit(SOCKET, { action: "refresh" });
}

async function startStarshipRound(encounterId) {
  if (!game.user.isGM) return;
  const encounter = Store.get(encounterId);
  if (!encounter || encounter.subsystemType !== "starship" || encounter.status !== "active" || encounter.starship.stage !== "role-selection" || starshipCalculatedOutcome(encounter)) return;
  if (!encounterParticipants(encounter).every((actor) => encounter.starship.roleSelections[actor.id])) return ui.notifications.warn("Each participating PC must claim a crew role before the round starts.");
  snapshot(encounter, `Start starship round ${encounter.currentRound}`);
  encounter.starship.stage = "actions";
  encounter.starship.actionSelections = {};
  await Store.save(encounter);
  game.socket.emit(SOCKET, { action: "refresh" });
}

async function nextStarshipRound(encounterId) {
  if (!game.user.isGM) return;
  const encounter = Store.get(encounterId);
  if (!encounter || encounter.subsystemType !== "starship" || encounter.status !== "active" || encounter.starship.stage !== "actions" || starshipCalculatedOutcome(encounter)) return;
  if (encounter.pendingChecks?.length) return ui.notifications.warn("Resolve or cancel pending crew actions before beginning the next round.");
  snapshot(encounter, `Begin starship round ${Number(encounter.currentRound) + 1}`);
  encounter.currentRound += 1;
  encounter.actorsActed = {};
  encounter.starship.roleSelections = {};
  encounter.starship.actionSelections = {};
  encounter.starship.stage = "role-selection";
  for (const ship of Object.values(encounter.starship.ships)) {
    const suppressed = !!ship.shieldRegenSuppressed;
    ship.shields = suppressed
      ? ship.shields
      : ship.shieldRefreshMode === "set"
        ? Math.min(ship.maxShields, ship.shieldRegen)
        : Math.min(ship.maxShields, Number(ship.shields) + ship.shieldRegen);
    ship.shieldRegenSuppressed = false;
  }
  await Store.save(encounter);
  await ChatMessage.create({ content: `<div class="influence-chat influence-result"><strong>Starship Round ${encounter.currentRound}</strong><p>Crew roles are open for selection. Shields regenerate where applicable.</p></div>`, style: CONST.CHAT_MESSAGE_STYLES.OOC, flags: { [MODULE_ID]: { messageKind: "result" } } });
  game.socket.emit(SOCKET, { action: "refresh" });
}

async function adjustStarshipValue(encounterId, path, delta) {
  if (!game.user.isGM || !Number.isFinite(delta)) return;
  const encounter = Store.get(encounterId);
  if (!encounter || encounter.subsystemType !== "starship") return;
  snapshot(encounter, `Adjust starship ${path}`);
  if (path === "countdown") encounter.starship.countdown.value = Math.max(0, encounter.starship.countdown.value + delta);
  else {
    const [shipId, key] = String(path).split(".");
    const ship = encounter.starship.ships[shipId];
    if (!ship || !["hp", "shields"].includes(key)) return;
    ship[key] = Math.max(0, Math.min(key === "hp" ? ship.maxHp : ship.maxShields, Number(ship[key]) + delta));
  }
  const priorOutcome = encounter.starship.outcome || "";
  updateStarshipCalculatedOutcome(encounter);
  await Store.save(encounter);
  await announceStarshipOutcome(encounter, priorOutcome);
  game.socket.emit(SOCKET, { action: "refresh" });
}

async function declareStarshipOutcome(encounterId, outcome) {
  if (!game.user.isGM || !["victory", "failure"].includes(outcome)) return;
  const encounter = Store.get(encounterId);
  if (!encounter || encounter.subsystemType !== "starship" || encounter.status !== "active" || encounter.starship.victoryMode !== "gm") return;
  snapshot(encounter, `Declare starship ${outcome}`);
  encounter.starship.outcome = outcome;
  await Store.save(encounter);
  await announceStarshipOutcome(encounter);
  game.socket.emit(SOCKET, { action: "refresh" });
}

async function requestStarshipCheck(encounter, actorId) {
  const actor = game.actors.get(actorId);
  const roleId = encounter?.starship?.roleSelections?.[actorId];
  const localSelection = encounterViewSelection(encounter);
  const selection = encounter?.starship?.actionSelections?.[actorId]
    ?? (!game.user.isGM && localSelection.starshipRound === Number(encounter.currentRound)
      ? { activityId: localSelection.starshipActionId, skillSlug: localSelection.starshipSkillSlug, proposed: !!localSelection.starshipProposed }
      : null);
  const activity = starshipActivityFor(encounter, roleId, selection?.activityId);
  const skill = starshipSelectedSkill(actor, activity, selection);
  if (!actor || !activity || !skill) return ui.notifications.warn("Choose a role, activity, and trained eligible statistic first.");
  if (encounter.actorsActed?.[actor.id]) return ui.notifications.warn(`${actor.name} has already acted this round.`);
  const payload = { action: "check-request", encounterId: encounter.id, npcId: starshipShipKey(encounter.starship, "hostile"), requesterId: game.user.id, actorId: actor.id, type: "starship", roleId, activityId: activity.id, skillSlug: skill.slug, skillLabel: skill.label, proposed: !!selection?.proposed };
  if (game.user.isGM) receiveCheckRequest(payload); else game.socket.emit(SOCKET, payload);
}

async function recordManualStarshipAction(encounter, actorId, selectionOverride = null) {
  if (!game.user.isGM) {
    const localSelection = encounterViewSelection(encounter);
    const selection = encounter?.starship?.actionSelections?.[actorId]
      ?? (localSelection.starshipRound === Number(encounter.currentRound)
        ? { activityId: localSelection.starshipActionId, skillSlug: localSelection.starshipSkillSlug, proposed: !!localSelection.starshipProposed }
        : null);
    return game.socket.emit(SOCKET, { action: "manual-starship-action", encounterId: encounter.id, actorId, selection, userId: game.user.id });
  }
  const actor = game.actors.get(actorId);
  const roleId = encounter?.starship?.roleSelections?.[actorId];
  const localSelection = encounterViewSelection(encounter);
  const selection = selectionOverride ?? encounter?.starship?.actionSelections?.[actorId]
    ?? (!game.user.isGM && localSelection.starshipRound === Number(encounter.currentRound)
      ? { activityId: localSelection.starshipActionId, skillSlug: localSelection.starshipSkillSlug, proposed: !!localSelection.starshipProposed }
      : null);
  const role = starshipRole(encounter, roleId);
  const activity = starshipActivityFor(encounter, roleId, selection?.activityId);
  const skill = starshipSelectedSkill(actor, activity, selection);
  if (!actor || !role || !activity || !skill) return ui.notifications.warn("Choose a role, activity, and trained eligible statistic first.");
  if (encounter.actorsActed?.[actor.id]) return ui.notifications.warn(`${actor.name} has already acted this round.`);
  snapshot(encounter, `${participantDisplayName(encounter, actor)}: ${activity.label} (manual)`);
  encounter.actorsActed[actor.id] = true;
  const hostileShip = starshipShip(encounter.starship, "hostile");
  encounter.checkLog.push({
    id: randomID(), actorId: actor.id, actorName: participantDisplayName(encounter, actor),
    npcId: starshipShipKey(encounter.starship, "hostile"), npcName: hostileShip?.name ?? "Hostile ship",
    type: "starship", skillLabel: skill.label, outcome: "Resolved Manually", phase: encounter.currentRound,
    timestamp: Date.now(), detailLabel: role.label, details: [`${activity.label} resolved at the table.`]
  });
  await Store.save(encounter);
  game.socket.emit(SOCKET, { action: "refresh" });
  await ChatMessage.create({
    content: `<div class="influence-chat"><strong>${esc(encounter.name)} — Manual Starship Action</strong><p>${esc(participantDisplayName(encounter, actor))} used ${esc(skill.label)} for ${esc(activity.label)}. The GM resolves the outcome at the table.</p></div>`,
    style: CONST.CHAT_MESSAGE_STYLES.OOC,
    flags: { [MODULE_ID]: { messageKind: "manual-starship-action" } }
  });
  tracker?.render({ force: false });
}

async function receiveManualStarshipAction(payload) {
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;
  const encounter = Store.get(payload.encounterId);
  const actor = game.actors.get(payload.actorId);
  const user = game.users.get(payload.userId);
  if (!encounter || encounter.subsystemType !== "starship" || !manualEncounterMode(encounter) || !actor || (!user?.isGM && !canUserControlActor(actor, user))) return;
  await recordManualStarshipAction(encounter, actor.id, payload.selection);
}

async function requestCheck(encounter, type, selectedActorId = null, selectedNpcId = null) {
  if (manualEncounterMode(encounter)) return ui.notifications.info("Manual Mode is enabled. Roll at the table; the GM records the outcome.");
  const npc = encounter.npcs.find((entry) => entry.id === selectedNpcId) ?? encounter.npcs.find((entry) => entry.id === encounter.activeNpcId) ?? encounter.npcs[0];
  const isResearch = type === "research" || encounter.subsystemType === "research";
  const isChase = type === "chase" || encounter.subsystemType === "chase";
  const isSkill = type === "skill" || encounter.subsystemType === "skill";
  const isInfiltration = type === "infiltration" || encounter.subsystemType === "infiltration";
  if (!npc) return ui.notifications.warn(isResearch ? "Choose a research source first." : isInfiltration ? "Choose an infiltration obstacle first." : "Choose an influence target first.");
  if (isChase && (!chaseObstacleAvailable(encounter, npc) || !chaseObstacleVisible(encounter, npc))) return ui.notifications.warn("That chase obstacle is not available.");
  if (isResearch && (npc.availability !== "available" || (npc.maximumPoints && npc.points >= npc.maximumPoints))) return ui.notifications.warn(`${npc.name} is not currently available for further research.`);
  const actor = (selectedActorId ? game.actors.get(selectedActorId) : null)
    ?? canvas.tokens.controlled[0]?.actor
    ?? game.user.character;
  if (!actor) return ui.notifications.warn("Select a participant, select a character token, or assign a user character first.");
  const npcName = targetDisplayName(npc);
  if (!encounterParticipants(encounter).some((participant) => participant.id === actor.id)) return ui.notifications.warn(`${actor.name} is not participating in this encounter.`);
  if (!game.user.isGM && !canUserControlActor(actor)) return ui.notifications.warn(`You must be an Owner of ${actor.name} to act for that character.`);
  if (isSkill && orderedSkillEncounter(encounter)) {
    const current = encounter.npcs.find((entry) => entry.id === encounter.activeNpcId);
    if (npc.id !== current?.id) return ui.notifications.warn("Only the current challenge is available.");
    if (!skillChallengeCanAct(encounter, current, actor.id)) return ui.notifications.warn(skillChallengeCompletionMode(current) === "designated-success" && !current.designatedActorId ? "The GM must choose the PC for this challenge first." : "This PC has already completed the current challenge.");
  }
  if (isResearch && !researchSourceAvailableForActor(npc, actor.id)) {
    const state = researchActorState(npc, actor.id);
    return ui.notifications.warn(state.availability === "unavailable" ? `${npcName} is unavailable to ${actor.name}.` : `${actor.name} has exhausted the Research Points available from ${npcName}.`);
  }
  if (encounter.actorsActed?.[actor.id]) return ui.notifications.warn(`${actor.name} has already acted this ${isResearch ? "research interval" : (isChase || isSkill || isInfiltration) ? "round" : "phase"}.`);
  let options = "";
  let selectableSkills = [];
  let attempts = [];
  if (type === "discovery") {
    const knownSkills = knownConfiguredSkills(actor, npc.discovery, npc, "secret");
    attempts = speculativeAttemptSkills(actor, npc, knownSkills);
    selectableSkills = knownSkills;
    const knownOptions = knownSkills.map((skill) => { const mod = actorStatisticModifier(actor, skill); return `<option value="configured:${skill.id}">${esc(skill.label)}${mod === null ? "" : ` (${signed(mod)})`}</option>`; }).join("");
    const attemptOptions = attempts.map((skill) => { const mod = actorStatisticModifier(actor, skill); return `<option value="actor:${esc(skill.slug)}">${esc(skill.label)}${mod === null ? "" : ` (${signed(mod)})`}</option>`; }).join("");
    options = `${knownOptions}${knownOptions && attemptOptions ? '<option disabled>────────── Other trained skills ──────────</option>' : ""}${attemptOptions}`;
  } else {
    const knownSkills = type === "influence"
      ? knownConfiguredSkills(actor, npc.influence, npc, "known")
      : isChase
        ? knownConfiguredSkills(actor, npc.influence, npc, "known", { allowShipGunnery: true })
        : availableSkillsForActor(actor, npc.influence, npc);
    // A listed check is the obvious route, but a trained character should be
    // able to pitch a sensible approach the GM did not configure in advance.
    // The GM decides whether that proposal is valid during adjudication.
    attempts = isInfiltration
      ? [...actorSkillChoices(actor), ...[perceptionChoice(actor)].filter(Boolean)]
        .filter((skill) => (skill.slug !== "esoteric-lore" || esotericLoreState(actor, npc)) && !knownSkills.some((known) => known.slug === skill.slug))
        .sort((a, b) => a.label.localeCompare(b.label))
      : speculativeAttemptSkills(actor, npc, knownSkills);
    selectableSkills = knownSkills;
    if (!knownSkills.length && !attempts.length) return ui.notifications.warn(`${actor.name} has no trained ${isResearch ? "Research" : (isChase || isInfiltration) ? "Overcome" : isSkill ? "Skill Encounter" : "Influence"} checks.`);
    const knownOptions = knownSkills.map((skill) => { const mod = actorStatisticModifier(actor, skill); return `<option value="configured:${skill.id}">${esc(skill.label)}${mod === null ? "" : ` (${signed(mod)})`}</option>`; }).join("");
    const attemptOptions = attempts.map((skill) => { const mod = actorStatisticModifier(actor, skill); return `<option value="actor:${esc(skill.slug)}">${esc(skill.label)}${mod === null ? "" : ` (${signed(mod)})`}</option>`; }).join("");
    options = `${knownOptions}${knownOptions && attemptOptions ? `<option disabled>────────── Other ${isInfiltration ? "skills" : "trained skills"} ──────────</option>` : ""}${attemptOptions}`;
  }
  new DialogV2({
    window: { title: `Make a Check: ${npcName}` },
    content: `<div><p>${isResearch ? "Source" : isInfiltration ? "Obstacle" : "Target"}: <strong>${esc(npcName)}</strong></p>${(isResearch || (isInfiltration && game.user.isGM)) && npc.requirements ? `<p class="hint"><strong>Requirements:</strong> ${esc(npc.requirements)}</p>` : ""}<div class="form-group"><label>Skill</label><select name="skill">${options}</select></div></div>`,
    buttons: [{ action: "request", default: true, icon: "fas fa-paper-plane", label: "Request Check", callback: (_event, button) => {
      const selection = String(button.form.elements.skill.value);
      const [source, value] = selection.split(":");
      const actorChoice = source === "actor" ? attempts.find((skill) => skill.slug === value) : null;
      const configuredChoice = source === "configured" ? selectableSkills.find((skill) => skill.id === value) : null;
      const anyLore = isAnyLoreSkill(configuredChoice);
      const payload = { action: "check-request", encounterId: encounter.id, npcId: npc.id, requesterId: game.user.id, actorId: actor.id, type,
        skillId: source === "configured" ? configuredChoice?.sourceSkillId ?? value : null,
        skillSlug: actorChoice?.slug ?? (anyLore ? configuredChoice?.slug : null),
        skillLabel: actorChoice?.label ?? (anyLore ? configuredChoice?.label : null), anyLore, diverseLore: !!configuredChoice?.diverseLore,
        proposed: source === "actor" };
      if (game.user.isGM) receiveCheckRequest(payload); else game.socket.emit(SOCKET, payload);
    } }]
  }).render({ force: true });
}

async function openGMTestPlayerCheck(encounter) {
  if (!game.user.isGM) return;
  if (encounter.subsystemType === "starship") return openGMTestStarshipCheck(encounter);
  const participants = encounterParticipants(encounter);
  if (!participants.length) return ui.notifications.warn("Add at least one participating PC before running a test check.");
  const availableNpcs = encounter.subsystemType === "skill" && orderedSkillEncounter(encounter)
    ? encounter.npcs.filter((npc) => npc.id === encounter.activeNpcId)
    : encounter.subsystemType === "chase"
      ? encounter.npcs.filter((npc) => chaseObstacleAvailable(encounter, npc))
      : encounter.npcs;
  if (!availableNpcs.length) return ui.notifications.warn("This encounter has no available target to test.");
  const actorOptions = participants.map((actor) => `<option value="${esc(actor.id)}">${esc(participantDisplayName(encounter, actor))}</option>`).join("");
  const targetOptions = availableNpcs.map((npc) => `<option value="${esc(npc.id)}">${esc(targetDisplayName(npc))}</option>`).join("");
  const type = encounter.subsystemType === "research" ? "research"
    : encounter.subsystemType === "chase" ? "chase"
      : encounter.subsystemType === "skill" ? "skill"
        : encounter.subsystemType === "infiltration" ? "infiltration"
          : "influence";
  new DialogV2({
    window: { title: "Test Player Check" },
    content: `<div class="influence-adjudicate"><p>Run the normal player check pipeline as a selected participant. This produces the same request, approval, roll, result, and check-log records as play.</p><div class="form-group"><label>PC</label><select name="actorId">${actorOptions}</select></div><div class="form-group"><label>${type === "research" ? "Research Source" : type === "chase" ? "Obstacle" : type === "skill" ? "Challenge" : type === "infiltration" ? "Obstacle" : "Influence Target"}</label><select name="npcId">${targetOptions}</select></div></div>`,
    buttons: [
      { action: "continue", default: true, icon: "fas fa-flask", label: "Choose Check", callback: (_event, button) => requestCheck(encounter, type, button.form.elements.actorId.value, button.form.elements.npcId.value) },
      { action: "cancel", label: "Cancel" }
    ]
  }).render({ force: true });
}

async function openGMTestStarshipCheck(encounter) {
  const participants = encounterParticipants(encounter);
  const roles = encounter.starship?.roles ?? [];
  if (!participants.length || !roles.length) return ui.notifications.warn("Add participating PCs and Starship roles before running a test check.");
  const actorOptions = participants.map((actor) => `<option value="${esc(actor.id)}">${esc(participantDisplayName(encounter, actor))}</option>`).join("");
  const roleOptions = roles.map((role) => `<option value="${esc(role.id)}">${esc(role.label)}</option>`).join("");
  new DialogV2({
    window: { title: "Test Starship Check" },
    content: `<div class="influence-adjudicate"><p>Choose the PC and crew role for this test. The next panel chooses a legal activity and statistic, then runs the normal approval, roll, chat-card, and outcome pipeline.</p><div class="form-group"><label>PC</label><select name="actorId">${actorOptions}</select></div><div class="form-group"><label>Crew Role</label><select name="roleId">${roleOptions}</select></div></div>`,
    buttons: [
      { action: "continue", default: true, icon: "fas fa-flask", label: "Choose Activity", callback: async (_event, button) => {
        const current = Store.get(encounter.id);
        const actorId = button.form.elements.actorId.value;
        const roleId = button.form.elements.roleId.value;
        current.starship.stage = "actions";
        current.starship.roleSelections = { [actorId]: roleId };
        current.starship.actionSelections = {};
        current.actorsActed = {};
        await Store.save(current);
        await openGMTestStarshipActivity(current, actorId, roleId);
      } },
      { action: "cancel", label: "Cancel" }
    ]
  }).render({ force: true });
}

async function openGMTestStarshipActivity(encounter, actorId, roleId) {
  const actor = game.actors.get(actorId);
  const role = starshipRole(encounter, roleId);
  const activities = role?.activities ?? [];
  if (!actor || !role || !activities.length) return ui.notifications.warn("That PC or crew role is no longer available.");
  const options = activities.map((activity) => {
    const skills = starshipActivityChoices(actor, activity);
    return `<option value="${esc(activity.id)}" ${skills.length ? "" : "disabled"}>${esc(activity.label)}${skills.length ? "" : " (no eligible statistic)"}</option>`;
  }).join("");
  new DialogV2({
    window: { title: `Test ${role.label} Action` },
    content: `<div class="influence-adjudicate"><div class="form-group"><label>Activity</label><select name="activityId">${options}</select></div><p class="hint">The test uses the first eligible statistic for the selected activity. Choose a different statistic through the normal player action controls when testing that specific branch.</p></div>`,
    buttons: [
      { action: "roll", default: true, icon: "fas fa-dice-d20", label: "Run Test Check", callback: async (_event, button) => {
        const current = Store.get(encounter.id);
        const activityId = button.form.elements.activityId.value;
        const activity = starshipActivityFor(current, roleId, activityId);
        const skill = starshipActivityChoices(actor, activity)[0];
        if (!skill) return ui.notifications.warn("That activity has no eligible statistic for this PC.");
        current.starship.actionSelections[actorId] = { activityId, skillSlug: skill.slug, skillLabel: skill.label, proposed: false };
        await Store.save(current);
        await requestStarshipCheck(current, actorId);
      } },
      { action: "cancel", label: "Cancel" }
    ]
  }).render({ force: true });
}

function resetEncounterRuntime(encounter) {
  encounter.currentPhase = 1;
  encounter.currentRound = 1;
  encounter.points = 0;
  encounter.researchPoints = 0;
  encounter.skillPoints = 0;
  encounter.skillPointsByActor = {};
  encounter.skillWinnerActorId = "";
  encounter.skillOutcome = "";
  encounter.chaseOutcome = "";
  encounter.actorsActed = {};
  encounter.phaseActions = {};
  encounter.activeActorId = "";
  encounter.pendingChecks = [];
  encounter.pendingDiscoveries = [];
  encounter.checkLog = [];
  encounter.history = [];
  encounter.discoveries = {};
  encounter.influenceRewardsManuallyRevealed = false;
  encounter.progressClock ??= { enabled: false, clockId: "" };
  encounter.progressClock.clockId = "";
  encounter.activeEffects = (encounter.activeEffects ?? []).map((effect) => ({ ...effect, remaining: effect.uses }));
  encounter.npcs = (encounter.npcs ?? []).filter((npc) => !npc.infiltrationComplicationId);
  encounter.npcs.forEach((npc) => {
    npc.points = 0;
    if (encounter.resetState?.npcAvailability?.[npc.id]) npc.availability = encounter.resetState.npcAvailability[npc.id];
    npc.researchByActor = {};
    npc.progressClockId = "";
    npc.infiltrationPointsByActor = {};
    npc.completed = false;
    npc.designatedActorId = "";
    npc.skillProgress = { successes: {}, failures: {} };
    npc.thresholds?.forEach((threshold) => threshold.boons?.forEach((boon) => {
      boon.remaining = boon.uses;
      boon.applied = false;
      boon.active = boon.activation === "automatic";
    }));
  });
  if (encounter.subsystemType === "chase") {
    encounter.activeNpcId = encounter.npcs[0]?.id ?? "";
    encounter.opponentPosition = encounter.subjectStartPosition;
  } else if (["skill", "infiltration"].includes(encounter.subsystemType)) {
    encounter.activeNpcId = encounter.npcs[0]?.id ?? "";
  }
  if (encounter.subsystemType === "infiltration" && encounter.infiltration) {
    encounter.infiltration.outcome = "";
    encounter.infiltration.awareness.points = 0;
    encounter.infiltration.awareness.clock.clockId = "";
    encounter.infiltration.awareness.thresholds.forEach((threshold) => { threshold.triggered = false; });
    encounter.infiltration.complications.forEach((complication) => {
      complication.triggered = false;
      complication.resolved = false;
      complication.runtimeObstacleId = "";
      complication.assignedActorId = "";
    });
  }
  if (encounter.subsystemType === "starship" && encounter.starship) {
    encounter.starship.stage = "role-selection";
    encounter.starship.roleSelections = {};
    encounter.starship.actionSelections = {};
    encounter.starship.outcome = "";
    if (encounter.resetState?.starshipShips) encounter.starship.ships = deepClone(encounter.resetState.starshipShips);
  }
}

async function resetActiveEncounter(encounterId) {
  const encounter = Store.get(encounterId);
  if (!encounter || !game.user.isGM) return;
  const confirmed = await DialogV2.confirm({
    window: { title: "Reset Encounter" },
    content: `<p>Reset <strong>${esc(encounter.name)}</strong> to its opening live state?</p><p>This clears progress, pending checks, discoveries, the check log, and Undo history. Encounter setup stays intact. Existing chat cards remain as a record of the test run.</p>`
  });
  if (!confirmed) return;
  resetEncounterRuntime(encounter);
  await Store.save(encounter);
  await ChatMessage.create({
    content: `<div class="influence-chat influence-result"><strong>Encounter Reset</strong><p>${esc(encounter.name)} has been reset for a fresh run.</p></div>`,
    style: CONST.CHAT_MESSAGE_STYLES.OOC,
    flags: { [MODULE_ID]: { messageKind: "result" } }
  });
  game.socket.emit(SOCKET, { action: "refresh" });
  tracker?.render({ force: true });
  renderInfluenceSidebar();
  renderCinematicHud();
  ui.notifications.info(`${encounter.name} reset.`);
}

function resolveTypedDcAdjustment(modifiers) {
  const typed = new Map();
  let total = 0;
  for (const modifier of modifiers) {
    const value = Number(modifier.value);
    if (!Number.isFinite(value) || value === 0) continue;
    const type = modifier.type || "untyped";
    if (type === "untyped") {
      total += value;
      continue;
    }
    const current = typed.get(type) ?? { bonus: 0, penalty: 0 };
    if (value > 0) current.bonus = Math.max(current.bonus, value);
    else current.penalty = Math.min(current.penalty, value);
    typed.set(type, current);
  }
  return total + [...typed.values()].reduce((sum, entry) => sum + entry.bonus + entry.penalty, 0);
}

function applicableBoons(encounter, request, skill) {
  const unlocked = encounter.subsystemType === "research"
    ? encounter.researchThresholds.flatMap((threshold) => threshold.points <= encounter.researchPoints ? threshold.boons : [])
    : encounter.npcs.flatMap((npc) => npc.thresholds.flatMap((threshold) => threshold.points <= npc.points ? threshold.boons : []));
  return [...unlocked, ...(encounter.activeEffects ?? [])].filter((b) => {
    if ((b.kind ?? "modifier") !== "modifier") return false;
    if (b.targetNpcId && b.targetNpcId !== request.npcId) return false;
    if ((b.remaining ?? b.uses) <= 0) return false;
    if (b.external || b.scope === "external") return false;
    if (b.mode === "narrative") return false;
    if (!["both", request.type, "external"].includes(b.scope)) return false;
    return !b.skills?.length || b.skills.includes(skill.slug);
  });
}

let adjudicationOpen = false;
let checkQueueOperation = Promise.resolve();

function receiveCheckRequest(payload) {
  checkQueueOperation = checkQueueOperation.then(() => enqueueCheckRequest(payload)).catch((error) => console.error(`${MODULE_ID} | Check queue operation failed`, error));
  return checkQueueOperation;
}

async function notifyPendingCheck(request, message) {
  const recipients = [...new Set([request.requesterId, ...ChatMessage.getWhisperRecipients("GM").map((user) => user.id)].filter(Boolean))];
  await ChatMessage.create({
    content: `<div class="influence-chat influence-check-canceled"><strong>Check Request Canceled</strong><p>${esc(message)}</p></div>`,
    whisper: recipients
  });
  game.socket.emit(SOCKET, { action: "check-request-status", userId: request.requesterId, message });
}

async function cancelPendingCheck(encounterId, requestId, reason) {
  const encounter = Store.get(encounterId);
  const request = encounter?.pendingChecks?.find((entry) => entry.id === requestId);
  if (!encounter || !request) return;
  encounter.pendingChecks = encounter.pendingChecks.filter((entry) => entry.id !== requestId);
  await Store.save(encounter);
  game.socket.emit(SOCKET, { action: "refresh" });
  await notifyPendingCheck(request, reason);
  tracker?.render({ force: true });
}

async function forgetPendingCheck(encounterId, requestId) {
  const encounter = Store.get(encounterId);
  const request = encounter?.pendingChecks?.find((entry) => entry.id === requestId);
  if (!encounter || !request) return;
  encounter.pendingChecks = encounter.pendingChecks.filter((entry) => entry.id !== requestId);
  await Store.save(encounter);
  game.socket.emit(SOCKET, { action: "check-request-status", userId: request.requesterId, message: "The GM cleared this check request." });
  game.socket.emit(SOCKET, { action: "refresh" });
  tracker?.render({ force: true });
}

async function reopenPlayerRoll(encounterId, requestId) {
  const encounter = Store.get(encounterId);
  const request = encounter?.pendingChecks?.find((entry) => entry.id === requestId);
  if (!encounter || !request || request.status !== "awaiting-final-result") return ui.notifications.info("That request does not have a submitted player roll to reopen.");
  request.status = "awaiting-player-roll";
  request.playerRoll = null;
  await Store.save(encounter);
  game.socket.emit(SOCKET, { action: "player-roll-approved", encounterId, requestId, userId: request.requesterId });
  game.socket.emit(SOCKET, { action: "refresh" });
  tracker?.render({ force: true });
}

async function chooseManualOutcome({ title = "Resolve Check Manually", hint = "This immediately applies the normal encounter result without rolling." } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    DialogV2.wait({
      window: { title },
      content: `<div class="form-group"><label>Final outcome</label><select name="degree"><option value="0">Critical Failure</option><option value="1">Failure</option><option value="2" selected>Success</option><option value="3">Critical Success</option></select><p class="hint">${esc(hint)}</p></div>`,
      buttons: [
        { action: "resolve", default: true, icon: "fas fa-check", label: "Apply Result", callback: (_event, button) => finish(Number(button.form.elements.degree.value)) },
        { action: "cancel", label: "Cancel", callback: () => finish(null) }
      ],
      close: () => finish(null)
    });
  });
}

async function resolveApprovedCheckManually(encounterId, requestId, requestedDegree = null) {
  const encounter = Store.get(encounterId);
  const request = encounter?.pendingChecks?.find((entry) => entry.id === requestId);
  if (!encounter || !request?.approval) return;
  const hasRequestedDegree = requestedDegree !== null
    && requestedDegree !== undefined
    && [0, 1, 2, 3].includes(Number(requestedDegree));
  const degree = hasRequestedDegree ? Number(requestedDegree) : await chooseManualOutcome();
  if (![0, 1, 2, 3].includes(degree)) return;
  const actor = game.actors.get(request.actorId);
  if (!actor) return cancelPendingCheck(encounter.id, request.id, "The acting PC is no longer available.");
  // Preserve the selected degree while marking this as a GM resolution. The
  // public card reports the outcome without pretending a d20 was rolled.
  const roll = { total: 0, degreeOfSuccess: degree, manual: true };
  if (request.type === "starship") {
    const { role, activity, skill, selected, dcAdjust } = request.approval;
    return executeStarshipCheck(encounter, request, actor, role, activity, { ...skill, invalidStarship: false }, selected, Number(dcAdjust) || 0, roll);
  }
  const { skill, selected, dcAdjust } = request.approval;
  return executeCheck(encounter, request, actor, { ...skill, invalidDiscovery: false, invalidInfluence: false }, selected, Number(dcAdjust) || 0, roll);
}

async function resolveCheckManually(encounterId, requestId) {
  const encounter = Store.get(encounterId);
  const request = encounter?.pendingChecks?.find((entry) => entry.id === requestId);
  if (!encounter || !request) return ui.notifications.warn("That queued check is no longer available.");
  if (request.status === "requested") return adjudicate(request, { resolveManually: true });
  return resolveApprovedCheckManually(encounterId, requestId);
}

async function correctResolvedOutcome(encounterId, logEntryId) {
  if (!game.user.isGM) return;
  const encounter = Store.get(encounterId);
  const original = encounter?.checkLog?.find((entry) => entry.id === logEntryId);
  const snapshotId = original?.correctionSnapshotId;
  const snapshotIndex = encounter?.history?.findIndex((entry) => entry.id === snapshotId) ?? -1;
  if (!encounter || !original || snapshotIndex < 0) return ui.notifications.warn("That check cannot be corrected because its pre-check snapshot is unavailable.");
  if (snapshotId !== [...(encounter.history ?? [])].findLast(isCheckSnapshot)?.id) return ui.notifications.warn("Correct Outcome is available only for the most recently resolved check.");
  const snapshotEntry = encounter.history[snapshotIndex];
  const originalOutcome = original.outcome;
  const actor = game.actors.get(original.actorId);
  const savedRequest = snapshotEntry.state?.pendingChecks?.find((entry) => entry.id === original.correctionRequestId);
  if (!actor || !savedRequest?.approval) return ui.notifications.warn("The original check request is no longer available for correction.");
  const degree = await chooseManualOutcome({
    title: "Correct Outcome",
    hint: `Replace ${original.actorName}'s ${originalOutcome} with the selected result. The encounter will recalculate from immediately before that check.`
  });
  if (![0, 1, 2, 3].includes(degree)) return;
  restoreLastCheck(encounter, snapshotEntry);
  const request = encounter.pendingChecks?.find((entry) => entry.id === original.correctionRequestId);
  if (!request?.approval) return ui.notifications.warn("The original check request could not be restored for correction.");
  const correction = { logEntryId: original.id, originalOutcome, correctedAt: Date.now() };
  const roll = { total: 0, degreeOfSuccess: degree, manual: true, correction };
  if (request.type === "starship") {
    const { role, activity, skill, selected, dcAdjust } = request.approval;
    return executeStarshipCheck(encounter, request, actor, role, activity, { ...skill, invalidStarship: false }, selected, Number(dcAdjust) || 0, roll);
  }
  const { skill, selected, dcAdjust } = request.approval;
  return executeCheck(encounter, request, actor, { ...skill, invalidDiscovery: false, invalidInfluence: false }, selected, Number(dcAdjust) || 0, roll);
}

async function approvePlayerCheck(encounter, request, actor, approval, { notifyPlayer = true } = {}) {
  // The request dialog can outlive a tracker refresh. Re-read the encounter
  // before changing its lifecycle state so an approval never writes an old
  // `requested` copy back over the queued request.
  const savedEncounter = Store.get(encounter.id);
  const savedRequest = savedEncounter?.pendingChecks?.find((entry) => entry.id === request.id);
  if (!savedEncounter || !savedRequest || savedRequest.status !== "requested") return;
  const existingEffectIds = new Set((savedEncounter.activeEffects ?? []).map((effect) => effect.id));
  savedEncounter.activeEffects ??= [];
  savedEncounter.activeEffects.push(...(encounter.activeEffects ?? []).filter((effect) => !existingEffectIds.has(effect.id)));
  savedRequest.status = "awaiting-player-roll";
  savedRequest.approval = deepClone(approval);
  savedRequest.playerRoll = null;
  savedRequest.approvedAt = Date.now();
  await Store.save(savedEncounter);
  const payload = { action: "player-roll-approved", encounterId: savedEncounter.id, requestId: savedRequest.id, userId: savedRequest.requesterId };
  // The GM's approval is the player's confirmation point. Ask the owning
  // player's client to create the native PF2e roll immediately so it remains
  // a player-authored chat card with normal Fortune-effect controls.
  if (notifyPlayer && savedRequest.requesterId === game.user.id) {
    ui.notifications.info("Check approved. Rolling it now.");
    await openApprovedPlayerRoll(payload);
  } else if (notifyPlayer) game.socket.emit(SOCKET, payload);
  game.socket.emit(SOCKET, { action: "refresh" });
  tracker?.render({ force: true });
}

async function rollApprovedPlayerCheck(encounterId, requestId) {
  return openApprovedPlayerRoll({ encounterId, requestId, userId: game.user.id });
}

function approvedCheckStatistic(actor, request) {
  const approval = request.approval ?? {};
  if (request.type === "starship") {
    const activity = approval.activity;
    return Number(activity?.attackBonus) > 0
      ? starshipFixedAttackStatistic(actor, Number(activity.attackBonus))
      : approval.skill?.slug === "simple-ranged"
        ? starshipSimpleRangedStatistic(actor)
        : skillStatistic(actor, approval.skill?.slug, approval.skill?.label);
  }
  const skill = approval.skill;
  return request.type === "chase" && skill?.slug === "attack"
    ? starshipSimpleRangedStatistic(actor)
    : skillStatistic(actor, skill?.slug, skill?.label);
}

function approvedRollModifiers(request) {
  return (request.approval?.selected ?? [])
    .filter((modifier) => modifier.mode !== "dc")
    .map((modifier) => new game.pf2e.Modifier({
      slug: `influence-${String(modifier.id).slugify()}`,
      label: modifier.label,
      modifier: Number(modifier.value),
      type: modifier.type || "untyped"
    }));
}

const approvedPlayerRollsInFlight = new Set();

async function approvedPlayerRollRequest(payload, attempts = 3) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const encounter = Store.get(payload.encounterId);
    const request = encounter?.pendingChecks?.find((entry) => entry.id === payload.requestId);
    if (encounter && request?.status === "awaiting-player-roll") return { encounter, request };
    if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

async function openApprovedPlayerRoll(payload) {
  if (payload.userId !== game.user.id) return;
  const rollKey = `${payload.encounterId}:${payload.requestId}`;
  if (approvedPlayerRollsInFlight.has(rollKey)) return;
  const approved = await approvedPlayerRollRequest(payload);
  if (!approved) return;
  const { encounter, request } = approved;
  approvedPlayerRollsInFlight.add(rollKey);
  const actor = game.actors.get(request.actorId);
  const statistic = approvedCheckStatistic(actor, request);
  try {
    if (!actor || !statistic?.roll) return ui.notifications.error(`${actor?.name ?? "That PC"} no longer has a rollable ${request.approval?.skill?.label ?? "statistic"}.`);
    const approval = request.approval;
    const roll = await statistic.roll.call(statistic, {
      dc: { value: Number(approval.effectiveDC), visible: false, label: `${encounter.name}: ${approval.skill.label}` },
      modifiers: approvedRollModifiers(request),
      extraRollOptions: [`influence:type:${request.type}`, `influence:encounter:${encounter.id}`, `influence:pending:${request.id}`],
      label: request.type === "starship" ? `${approval.role?.label ?? "Crew"}: ${approval.activity?.label ?? approval.skill.label}` : `${request.type.titleCase()}: ${targetDisplayName(encounter.npcs.find((npc) => npc.id === request.npcId))}`,
      // The roll belongs to the player so PF2e's native Hero Point reroll is
      // available. Influence, Chase, Research, Skill, and Starship checks are
      // public; Discovery remains GM blind. The module's sanitized result card
      // still controls whether a DC or success margin is disclosed.
      messageMode: request.type === "discovery" ? "blind" : "public",
      skipDialog: true,
      createMessage: true
    });
    // The native ChatMessage hooks record this roll. Keeping one reporting
    // path prevents an original result from racing a Fortune replacement.
    if (!roll) return;
  } finally {
    approvedPlayerRollsInFlight.delete(rollKey);
  }
}

function reportPlayerRoll(payload) {
  if (game.user.isGM && game.users.activeGM?.id === game.user.id) return receivePlayerRoll(payload);
  game.socket.emit(SOCKET, { action: "player-roll-recorded", ...payload });
}

function playerRollRecordedAt(payload) {
  const recordedAt = Number(payload?.recordedAt);
  return Number.isFinite(recordedAt) && recordedAt > 0 ? recordedAt : Date.now();
}

function shouldStorePlayerRoll(current, next) {
  if (!current) return true;
  const currentAt = Number(current.recordedAt) || 0;
  const nextAt = playerRollRecordedAt(next);
  if (nextAt < currentAt) return false;
  if (nextAt > currentAt) return true;
  return current.messageId !== (next.messageId ?? "")
    || Number(current.total) !== Number(next.total)
    || Number(current.degree) !== Number(next.degree);
}

const pendingPlayerRollUpdateQueues = new Map();

function receivePlayerRoll(payload) {
  const key = `${payload?.encounterId ?? ""}:${payload?.requestId ?? ""}`;
  if (!payload?.encounterId || !payload?.requestId) return Promise.resolve();
  const previous = pendingPlayerRollUpdateQueues.get(key) ?? Promise.resolve();
  const queued = previous.catch(() => undefined).then(() => receivePlayerRollNow(payload));
  pendingPlayerRollUpdateQueues.set(key, queued);
  queued.finally(() => {
    if (pendingPlayerRollUpdateQueues.get(key) === queued) pendingPlayerRollUpdateQueues.delete(key);
  }).catch((error) => console.error(`${MODULE_ID} | could not record player roll`, error));
  return queued;
}

async function receivePlayerRollNow(payload) {
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;
  const encounter = Store.get(payload.encounterId);
  const request = encounter?.pendingChecks?.find((entry) => entry.id === payload.requestId);
  const total = Number(payload.total);
  const degree = Number(payload.degree);
  if (!encounter || !request || request.requesterId !== payload.userId || !PLAYER_ROLL_STATES.has(request.status) || !Number.isFinite(total) || ![0, 1, 2, 3].includes(degree)) return;
  const recordedAt = playerRollRecordedAt(payload);
  if (!shouldStorePlayerRoll(request.playerRoll, { ...payload, recordedAt })) return;
  request.status = "awaiting-final-result";
  request.playerRoll = { total, degree, messageId: payload.messageId ?? request.playerRoll?.messageId ?? "", recordedAt };
  await Store.save(encounter);
  if (payload.autoSubmit) return resolveSubmittedPlayerRoll({ encounterId: encounter.id, requestId: request.id, userId: request.requesterId });
  game.socket.emit(SOCKET, { action: "refresh" });
  tracker?.render({ force: true });
}

async function submitApprovedPlayerCheck(encounterId, requestId) {
  const encounter = Store.get(encounterId);
  const request = encounter?.pendingChecks?.find((entry) => entry.id === requestId);
  if (!request || request.requesterId !== game.user.id || request.status !== "awaiting-final-result" || !request.playerRoll) return ui.notifications.warn("Roll this approved check before submitting it.");
  const payload = { action: "player-roll-submit", encounterId, requestId, userId: game.user.id };
  if (game.user.isGM && game.users.activeGM?.id === game.user.id) return resolveSubmittedPlayerRoll(payload);
  game.socket.emit(SOCKET, payload);
}

async function resolveSubmittedPlayerRoll(payload) {
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;
  const encounter = Store.get(payload.encounterId);
  const request = encounter?.pendingChecks?.find((entry) => entry.id === payload.requestId);
  if (!encounter || !request || request.requesterId !== payload.userId || request.status !== "awaiting-final-result" || !request.playerRoll || !request.approval) return;
  const actor = game.actors.get(request.actorId);
  if (!actor) return cancelPendingCheck(encounter.id, request.id, "The acting PC is no longer available.");
  const roll = { total: Number(request.playerRoll.total), degreeOfSuccess: Number(request.playerRoll.degree) };
  if (request.type === "starship") {
    const { role, activity, skill, selected, dcAdjust } = request.approval;
    return executeStarshipCheck(encounter, request, actor, role, activity, skill, selected, Number(dcAdjust) || 0, roll);
  }
  const { skill, selected, dcAdjust } = request.approval;
  return executeCheck(encounter, request, actor, skill, selected, Number(dcAdjust) || 0, roll);
}

async function enqueueCheckRequest(payload) {
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;
  const encounter = Store.get(payload.encounterId);
  if (manualEncounterMode(encounter)) {
    game.socket.emit(SOCKET, { action: "check-request-status", userId: payload.requesterId, message: "Manual Mode is enabled. Roll at the table; the GM records the outcome." });
    return;
  }
  const actor = game.actors.get(payload.actorId);
  const npc = encounter?.npcs?.find((entry) => entry.id === payload.npcId);
  const starship = encounter?.subsystemType === "starship" && payload.type === "starship";
  if (!encounter || encounter.status !== "active" || !actor || (!npc && !starship)) return ui.notifications.warn("That check request is no longer valid.");
  if (starship) {
    const roleId = encounter.starship.roleSelections[actor.id];
    const activity = starshipActivityFor(encounter, roleId, payload.activityId);
    const skill = starshipSelectedSkill(actor, activity, payload);
    if (encounter.starship.stage !== "actions" || roleId !== payload.roleId || !activity || !skill || encounter.actorsActed?.[actor.id]) return ui.notifications.warn("That crew action is no longer available.");
  }
  if (encounter.skillOutcome || encounter.chaseOutcome || encounter.infiltration?.outcome) return ui.notifications.warn("That encounter has already concluded.");
  if (payload.type === "chase" && (!chaseObstacleAvailable(encounter, npc) || !chaseObstacleVisible(encounter, npc, !!game.users.get(payload.requesterId)?.isGM))) return ui.notifications.warn("That chase obstacle is not available.");
  if (payload.type === "skill" && orderedSkillEncounter(encounter)) {
    const current = encounter.npcs.find((entry) => entry.id === encounter.activeNpcId);
    if (npc.id !== current?.id || !skillChallengeCanAct(encounter, current, actor.id)) {
      game.socket.emit(SOCKET, { action: "check-request-status", userId: payload.requesterId, message: "That PC cannot attempt this Skill Challenge right now." });
      return;
    }
  }
  if (encounter.pendingChecks.some((entry) => entry.actorId === payload.actorId)) {
    game.socket.emit(SOCKET, { action: "check-request-status", userId: payload.requesterId, message: `${participantDisplayName(encounter, actor)} already has a check waiting for the GM.` });
    return;
  }
  const request = { ...payload, id: payload.id || randomID(), submittedAt: Date.now() };
  encounter.pendingChecks.push(request);
  await Store.save(encounter);
  const skillList = request.type === "discovery" ? npc?.discovery : npc?.influence;
  const skill = starship ? starshipSelectedSkill(actor, starshipActivityFor(encounter, request.roleId, request.activityId), request) : skillList.find((entry) => entry.id === request.skillId || entry.slug === request.skillSlug);
  const actorName = participantDisplayName(encounter, actor);
  const npcName = starship ? (starshipShip(encounter.starship, "hostile")?.name ?? "Hostile ship") : targetDisplayName(npc);
  const requestLine = starship
    ? `${esc(actorName)} requested ${esc(starshipActivityFor(encounter, request.roleId, request.activityId)?.label ?? "a crew action")} using ${esc(skill?.label ?? request.skillLabel ?? "an unknown statistic")}.`
    : `${esc(actorName)} requested a check against ${esc(npcName)} using ${esc(skill?.label ?? request.skillLabel ?? "an unknown skill")}.`;
  await ChatMessage.create({ content: `<div class="influence-chat influence-check-request"><strong>Check Requested</strong><p>${requestLine}</p></div>` });
  game.socket.emit(SOCKET, { action: "check-request-status", userId: request.requesterId, message: `${actorName}'s check request is queued for the GM.` });
  game.socket.emit(SOCKET, { action: "refresh" });
  tracker?.render({ force: true });
  if (!adjudicationOpen) adjudicate(request);
}

async function adjudicate(request, { resolveManually = false } = {}) {
  if (!game.user.isGM) return;
  if (adjudicationOpen) return ui.notifications.info("Finish the current adjudication before opening another request.");
  const encounter = Store.get(request.encounterId);
  const actor = game.actors.get(request.actorId);
  if (!encounter || !encounter.pendingChecks.some((entry) => entry.id === request.id)) return ui.notifications.error("The requested check is no longer available.");
  if ((request.status ?? "requested") !== "requested") return ui.notifications.info("That check is already awaiting the player's roll or final result.");
  if (!actor) return cancelPendingCheck(encounter.id, request.id, "The acting PC is no longer available.");
  if (request.type === "starship" && encounter.subsystemType === "starship") return adjudicateStarship(request, encounter, actor, { resolveManually });
  const npc = encounter.npcs.find((entry) => entry.id === request.npcId);
  if (!npc) return cancelPendingCheck(encounter.id, request.id, "The requested target is no longer available.");
  const actorName = participantDisplayName(encounter, actor);
  const npcName = targetDisplayName(npc);
  if (encounter.actorsActed?.[actor.id]) return cancelPendingCheck(encounter.id, request.id, `${actorName} has already acted this round.`);
  if (request.type === "chase" && !chaseObstacleAvailable(encounter, npc)) {
    return cancelPendingCheck(encounter.id, request.id, `${npcName} is no longer available.`);
  }
  if (request.type === "skill" && encounter.skillOutcome) return cancelPendingCheck(encounter.id, request.id, "The Skill Encounter has already concluded.");
  if (request.type === "skill" && orderedSkillEncounter(encounter) && !skillChallengeCanAct(encounter, npc, actor.id)) {
    return cancelPendingCheck(encounter.id, request.id, "That PC cannot attempt this Skill Challenge right now.");
  }
  if (request.type === "research" && !researchSourceAvailableForActor(npc, actor.id)) {
    const state = researchActorState(npc, actor.id);
    return cancelPendingCheck(encounter.id, request.id, state.availability === "unavailable" ? `${npcName} is unavailable to ${actorName}.` : `${actorName} has exhausted the Research Points available from ${npcName}.`);
  }
  if (request.type === "infiltration") {
    const objective = infiltrationActorObjective(encounter, actor.id);
    if (npc.infiltrationNarrativeOnly) return cancelPendingCheck(encounter.id, request.id, `${npcName} is a narrative-only obstacle.`);
    if (!objective || npc.infiltrationObjectiveId !== objective.id) return cancelPendingCheck(encounter.id, request.id, `${npcName} is not this character's current Infiltration objective.`);
    if (npc.infiltrationAssignedActorId && npc.infiltrationAssignedActorId !== actor.id) return cancelPendingCheck(encounter.id, request.id, `${npcName} must be handled by ${participantDisplayName(encounter, game.actors.get(npc.infiltrationAssignedActorId))}.`);
  }
  request.npcId = npc.id;
  const list = request.type === "discovery" ? npc.discovery : npc.influence;
  let skill = request.skillId ? list.find((s) => s.id === request.skillId) : list.find((s) => s.slug === request.skillSlug);
  if (skill?.anyLore && request.skillSlug) skill = { ...skill, slug: request.skillSlug, label: request.skillLabel ?? skill.label, lore: true };
  if (!skill && request.proposed) {
    // Every ordinary encounter type accepts a trained proposed skill. The GM
    // decides whether it is valid, chooses any DC adjustment, and can save it
    // as a future option. Discovery retains its special secret-skill behavior.
    const secret = request.type === "discovery" ? list.find((entry) => entry.secret) : null;
    const fallback = secret ?? list[0];
    skill = {
      id: `attempt:${request.skillSlug}`,
      slug: request.skillSlug,
      label: request.skillLabel ?? request.skillSlug,
      dc: Number(fallback?.dc ?? 20),
      lore: isLoreSkill({ slug: request.skillSlug, label: request.skillLabel }),
      invalidAttempt: true,
      invalidDiscovery: request.type === "discovery",
      invalidInfluence: request.type === "influence"
    };
  }
  if (!skill) return cancelPendingCheck(encounter.id, request.id, "The requested skill is no longer available.");
  if (skill.slug === "esoteric-lore") {
    const state = esotericLoreState(actor, npc);
    if (!state) return cancelPendingCheck(encounter.id, request.id, "Esoteric Lore is not available for this target.");
    request.diverseLore = !!state.diverseLore;
  } else request.diverseLore = false;
  encounter.activeActorId = actor.id;
  encounter.activeNpcId = npc.id;
  await Store.save(encounter);
  game.socket.emit(SOCKET, { action: "refresh" });
  tracker?.render({ force: false });
  renderCinematicHud();
  renderInfluenceSidebar();
  const mods = [
    ...(request.diverseLore ? [{ id: "diverse-lore", label: "Diverse Lore", value: -2, type: "circumstance", mode: "roll", description: "Required for this subject", enforced: true }] : []),
    { id: "weakness", label: npc.weakness.label, value: npc.weakness.value, type: npc.weakness.type, mode: npc.weakness.mode ?? "roll", description: npc.weakness.description },
    { id: "strength", label: npc.strength.label, value: npc.strength.value, type: npc.strength.type, mode: npc.strength.mode ?? "roll", description: npc.strength.description },
    ...applicableBoons(encounter, request, skill).map((b) => ({ ...b, id: `boon:${b.id}`, description: b.mode === "dc" ? "DC adjustment" : "Unlocked boon" }))
  ].filter((modifier) => modifier.id.startsWith("boon:") || modifier.description || Number(modifier.value));
  const customMods = [];
  const rows = mods.map((m) => `<label class="influence-mod"><input type="checkbox" name="mod" value="${m.id}" ${(m.enforced || (m.id.startsWith("boon:") && m.activation === "automatic")) ? "checked" : ""} ${m.enforced ? "disabled" : ""}> <strong>${esc(m.label)}</strong> ${signed(Number(m.value))} <small>${esc(m.description ?? "")}</small></label>`).join("");
  const creativeRequest = !!request.proposed && skill.invalidAttempt;
  const invalidNotice = creativeRequest
    ? `<p class="hint"><strong>GM:</strong> ${esc(skill.label)} is not among this ${esc(request.type === "skill" ? "Skill Challenge" : request.type.titleCase())}'s configured skills. Approve it below to use this check; otherwise it resolves as a failure.</p>`
    : "";
  const creativeControls = creativeRequest
    ? `<section class="creative-check-decision"><h4>Unlisted approach</h4><label><input type="checkbox" name="allowCreative"> Treat <strong>${esc(skill.label)}</strong> as valid for this check</label><label><input type="checkbox" name="saveCreative" disabled> Add it as a listed option for this target</label><p class="hint">Leaving this unchecked preserves the normal invalid-check result.</p></section>`
    : "";
  const manualOutcome = resolveManually ? `<div class="form-group"><label>Final outcome</label><select name="manualDegree"><option value="0">Critical Failure</option><option value="1">Failure</option><option value="2" selected>Success</option><option value="3">Critical Success</option></select></div>` : "";
  const content = `<div class="influence-adjudicate"><p><strong>${esc(actorName)}</strong> influences <strong>${esc(npcName)}</strong>: ${esc(skill.label)} vs. DC ${skill.dc}</p>${invalidNotice}${creativeControls}${rows}<hr><h4>Custom modifiers</h4><div class="form-group"><input name="customLabel" placeholder="Narrative circumstance"><input type="number" name="customValue" value="0"></div><div class="form-group"><label>Type</label><select name="customType"><option>circumstance</option><option>status</option><option>item</option><option>untyped</option></select><label><input type="checkbox" name="saveCustom"> Keep for this target</label><button type="button" data-action="add-custom"><i class="fas fa-plus"></i> Add Modifier</button></div><div class="custom-modifiers"></div><div class="form-group"><label>DC adjustment</label><input type="number" name="dcAdjust" value="0"><p class="hint">Positive raises the DC; negative lowers it.</p></div>${manualOutcome}</div>`;
  const adjudicationContent = request.type === "research" ? content.replace(" influences ", " researches ") : request.type === "chase" ? content.replace(" influences ", " attempts ") : request.type === "infiltration" ? content.replace(" influences ", " infiltrates ") : request.type === "skill" ? content.replace(" influences ", " tackles ") : content;
  adjudicationOpen = true;
  DialogV2.wait({
    window: { title: `Adjudicate ${request.type === "research" ? "Research" : request.type === "chase" ? "Chase" : request.type === "infiltration" ? "Infiltration" : request.type === "skill" ? "Skill Encounter" : "Influence"} Check` }, position: { width: 520 }, content: adjudicationContent,
    render: (_event, app) => {
      const html = app.element;
      const renderCustomMods = () => html.querySelector(".custom-modifiers").innerHTML = customMods.map((mod) => `<div class="custom-modifier"><span><strong>${esc(mod.label)}</strong> ${signed(mod.value)} (${esc(mod.type)})${mod.persist ? " — kept" : ""}</span><button type="button" data-remove-custom="${mod.id}" title="Remove modifier"><i class="fas fa-times"></i></button></div>`).join("");
      html.querySelector('[data-action="add-custom"]').addEventListener("click", () => {
        const value = Number(html.querySelector('[name="customValue"]')?.value);
        if (!Number.isFinite(value) || value === 0) return ui.notifications.warn("Enter a non-zero modifier before adding it.");
        customMods.push({ id: randomID(), label: html.querySelector('[name="customLabel"]')?.value?.trim() || "Situational Modifier",
          value, type: html.querySelector('[name="customType"]')?.value, persist: html.querySelector('[name="saveCustom"]').checked });
        html.querySelector('[name="customLabel"]').value = "";
        html.querySelector('[name="customValue"]').value = 0;
        html.querySelector('[name="saveCustom"]').checked = false;
        renderCustomMods();
      });
      html.querySelector(".custom-modifiers").addEventListener("click", (event) => {
        const button = event.target.closest("[data-remove-custom]");
        if (!button) return;
        const index = customMods.findIndex((mod) => mod.id === button.dataset.removeCustom);
        if (index >= 0) customMods.splice(index, 1);
        renderCustomMods();
      });
      const allowCreative = html.querySelector('[name="allowCreative"]');
      const saveCreative = html.querySelector('[name="saveCreative"]');
      if (allowCreative && saveCreative) allowCreative.addEventListener("change", () => {
        saveCreative.disabled = !allowCreative.checked;
        if (!allowCreative.checked) saveCreative.checked = false;
      });
    },
    buttons: [
      { action: "roll", default: true, icon: "fas fa-check", label: resolveManually ? "Apply Result" : "Approve Check", callback: async (_event, button, dialog) => {
        const html = button.form;
        const selectedIds = Array.from(html.querySelectorAll('[name="mod"]:checked'), (element) => element.value);
        const selected = mods.map((m) => ({ ...m, selected: m.enforced || selectedIds.includes(m.id) }));
        selected.push(...customMods.map((mod) => ({ ...mod, selected: true })));
        const boonDcAdjust = resolveTypedDcAdjustment(selected.filter((m) => m.selected && m.mode === "dc"));
        const dcAdjust = (Number(html.querySelector('[name="dcAdjust"]')?.value) || 0) + boonDcAdjust;
        const allowCreative = !!html.querySelector('[name="allowCreative"]')?.checked;
        const resolvedSkill = allowCreative ? { ...skill, invalidAttempt: false, invalidDiscovery: false, invalidInfluence: false } : skill;
        if (allowCreative && html.querySelector('[name="saveCreative"]')?.checked) {
          if (!list.some((entry) => entry.slug === resolvedSkill.slug)) {
            list.push({
              id: randomID(), slug: resolvedSkill.slug, label: resolvedSkill.label, description: "",
              dc: Number(resolvedSkill.dc) + dcAdjust, dcModified: true, lore: isLoreSkill(resolvedSkill),
              secret: request.type === "discovery" ? false : undefined,
              known: ["influence", "chase", "infiltration"].includes(request.type) ? true : undefined
            });
            await Store.save(encounter);
          }
        }
        encounter.activeEffects.push(...customMods.filter((mod) => mod.persist).map((mod) => ({ id: randomID(), kind: "modifier", targetNpcId: npc.id, label: mod.label, value: mod.value, type: mod.type, mode: "roll", scope: "both", skills: [], uses: 999, remaining: 999 })));
        await approvePlayerCheck(encounter, request, actor, {
          skill: resolvedSkill,
          selected: selected.filter((m) => m.selected),
          dcAdjust,
          effectiveDC: Number(resolvedSkill.dc) + dcAdjust
        }, { notifyPlayer: !resolveManually });
        if (resolveManually) {
          await resolveApprovedCheckManually(encounter.id, request.id, Number(html.querySelector('[name="manualDegree"]')?.value));
          return dialog?.close?.();
        }
      } },
      { action: "cancel", label: "Return to Queue" }
    ], close: () => { adjudicationOpen = false; }
  });
}

async function adjudicateStarship(request, encounter, actor, { resolveManually = false } = {}) {
  if (encounter.starship.stage !== "actions" || encounter.actorsActed?.[actor.id]) return cancelPendingCheck(encounter.id, request.id, "That crew action is no longer available.");
  const role = starshipRole(encounter, request.roleId);
  const activity = starshipActivityFor(encounter, request.roleId, request.activityId);
  const skill = starshipSelectedSkill(actor, activity, request);
  if (!role || !activity || !skill) return cancelPendingCheck(encounter.id, request.id, "That crew action or statistic is no longer available.");
  const actorName = participantDisplayName(encounter, actor);
  const creativeControls = request.proposed
    ? `<section class="creative-check-decision"><h4>Unlisted approach</h4><label><input type="checkbox" name="allowCreative"> Treat <strong>${esc(skill.label)}</strong> as valid for this action</label><label><input type="checkbox" name="saveCreative" disabled> Add it as a listed statistic for ${esc(activity.label)}</label><p class="hint">Leaving this unchecked resolves the proposed approach as a failure.</p></section>`
    : "";
  const mods = [
    ...(encounter.starship.modifiers ?? []),
    ...(encounter.activeEffects ?? []).filter((effect) => !effect.targetNpcId && effect.mode !== "narrative")
  ];
  const rows = mods.map((modifier) => `<label class="influence-mod"><input type="checkbox" name="mod" value="${esc(modifier.id)}"> <strong>${esc(modifier.label)}</strong> ${signed(Number(modifier.value))}<small>${esc(modifier.description ?? "")}</small></label>`).join("");
  const customMods = [];
  adjudicationOpen = true;
  DialogV2.wait({
    window: { title: `Adjudicate ${role.label}: ${activity.label}` }, position: { width: 560 },
    content: `<div class="influence-adjudicate"><p><strong>${esc(actorName)}</strong> uses <strong>${esc(skill.label)}</strong> for <strong>${esc(activity.label)}</strong> against DC ${activity.dc}.</p>${creativeControls}${rows}<hr><h4>Additional modifier</h4><div class="form-group"><input name="customLabel" placeholder="Narrative circumstance"><input type="number" name="customValue" value="0"></div><div class="form-group"><label>Type</label><select name="customType"><option>circumstance</option><option>status</option><option>item</option><option>untyped</option></select><button type="button" data-action="add-custom"><i class="fas fa-plus"></i> Add Modifier</button></div><div class="custom-modifiers"></div><div class="form-group"><label>DC adjustment</label><input type="number" name="dcAdjust" value="0"></div>${resolveManually ? `<div class="form-group"><label>Final outcome</label><select name="manualDegree"><option value="0">Critical Failure</option><option value="1">Failure</option><option value="2" selected>Success</option><option value="3">Critical Success</option></select></div>` : ""}</div>`,
    render: (_event, app) => {
      const html = app.element;
      const renderCustomMods = () => html.querySelector(".custom-modifiers").innerHTML = customMods.map((mod) => `<div class="custom-modifier"><span><strong>${esc(mod.label)}</strong> ${signed(mod.value)} (${esc(mod.type)})</span><button type="button" data-remove-custom="${mod.id}"><i class="fas fa-times"></i></button></div>`).join("");
      html.querySelector('[data-action="add-custom"]').addEventListener("click", () => {
        const value = Number(html.querySelector('[name="customValue"]')?.value);
        if (!Number.isFinite(value) || value === 0) return ui.notifications.warn("Enter a non-zero modifier before adding it.");
        customMods.push({ id: randomID(), label: html.querySelector('[name="customLabel"]')?.value?.trim() || "Situational Modifier", value, type: html.querySelector('[name="customType"]')?.value, mode: "roll" });
        html.querySelector('[name="customLabel"]').value = "";
        html.querySelector('[name="customValue"]').value = 0;
        renderCustomMods();
      });
      html.querySelector(".custom-modifiers").addEventListener("click", (event) => {
        const button = event.target.closest("[data-remove-custom]");
        if (!button) return;
        const index = customMods.findIndex((mod) => mod.id === button.dataset.removeCustom);
        if (index >= 0) customMods.splice(index, 1);
        renderCustomMods();
      });
      const allowCreative = html.querySelector('[name="allowCreative"]');
      const saveCreative = html.querySelector('[name="saveCreative"]');
      if (allowCreative && saveCreative) allowCreative.addEventListener("change", () => {
        saveCreative.disabled = !allowCreative.checked;
        if (!allowCreative.checked) saveCreative.checked = false;
      });
    },
    buttons: [
      { action: "roll", default: true, icon: "fas fa-check", label: resolveManually ? "Apply Result" : "Approve Check", callback: async (_event, button, dialog) => {
        const html = button.form;
        const selectedIds = Array.from(html.querySelectorAll('[name="mod"]:checked'), (element) => element.value);
        const selected = [...mods.filter((modifier) => selectedIds.includes(modifier.id)), ...customMods];
        const dcAdjust = Number(html.querySelector('[name="dcAdjust"]')?.value) || 0;
        const allowCreative = !!html.querySelector('[name="allowCreative"]')?.checked;
        const resolvedSkill = allowCreative ? { ...skill, invalidStarship: false } : { ...skill, invalidStarship: !!request.proposed };
        if (allowCreative && html.querySelector('[name="saveCreative"]')?.checked && !activity.skills.includes(skill.slug)) {
          activity.skills.push(skill.slug);
          await Store.save(encounter);
        }
        await approvePlayerCheck(encounter, request, actor, {
          role,
          activity,
          skill: resolvedSkill,
          selected,
          dcAdjust,
          effectiveDC: Number(activity.dc) + dcAdjust
        }, { notifyPlayer: !resolveManually });
        if (resolveManually) {
          await resolveApprovedCheckManually(encounter.id, request.id, Number(html.querySelector('[name="manualDegree"]')?.value));
          return dialog?.close?.();
        }
      } },
      { action: "cancel", label: "Return to Queue" }
    ], close: () => { adjudicationOpen = false; }
  });
}

async function executeStarshipCheck(encounter, request, actor, role, activity, skill, selected, dcAdjust, resolvedRoll = null) {
  const effectiveDC = Number(activity.dc) + dcAdjust;
  let roll = resolvedRoll;
  if (!roll) {
    const statistic = Number(activity.attackBonus) > 0
      ? starshipFixedAttackStatistic(actor, Number(activity.attackBonus))
      : skill.slug === "simple-ranged"
        ? starshipSimpleRangedStatistic(actor)
        : skillStatistic(actor, skill.slug, skill.label);
    if (!statistic?.roll) return ui.notifications.error(`${actor.name} has no rollable ${skill.label} statistic.`);
    const rollModifiers = selected.map((modifier) => new game.pf2e.Modifier({ slug: `starship-${String(modifier.id).slugify()}`, label: modifier.label, modifier: Number(modifier.value), type: modifier.type || "untyped" }));
    roll = await statistic.roll.call(statistic, {
      dc: { value: effectiveDC, visible: false, label: `${encounter.name} — ${activity.label}` },
      modifiers: rollModifiers,
      extraRollOptions: [`influence:starship:${activity.id}`, `influence:encounter:${encounter.id}`],
      label: `${role.label}: ${activity.label}`,
      messageMode: "public",
      createMessage: true
    });
  }
  if (!roll) return;
  const degree = skill.invalidStarship ? 1 : Number(roll.degreeOfSuccess ?? roll.options?.degreeOfSuccess);
  const outcome = ["Critical Failure", "Failure", "Success", "Critical Success"][degree] ?? "Unknown";
  const outcomeClass = ["critical-failure", "failure", "success", "critical-success"][degree] ?? "unknown";
  const actorName = participantDisplayName(encounter, actor);
  const correctionSnapshot = snapshot(encounter, `${actorName}: ${activity.label}`, { kind: "check" });
  const hostileShip = starshipShip(encounter.starship, "hostile");
  const logEntry = { id: randomID(), actorId: actor.id, actorName, npcId: starshipShipKey(encounter.starship, "hostile"), npcName: hostileShip?.name ?? "Hostile ship", type: "starship", skillLabel: skill.label, outcome: skill.invalidStarship ? `${outcome} — Invalid Crew Statistic` : outcome, phase: encounter.currentRound, timestamp: Date.now(), detailLabel: role.label, details: [activity.label] };
  logEntry.correctionSnapshotId = correctionSnapshot.id;
  logEntry.correctionRequestId = request.id;
  if (roll.correction) logEntry.correctedFrom = roll.correction;
  encounter.checkLog.push(logEntry);
  encounter.actorsActed[actor.id] = true;
  encounter.pendingChecks = encounter.pendingChecks.filter((entry) => entry.id !== request.id);
  let damageReport = "";
  if (activity.damage && degree >= 2) {
    const formula = degree === 3 ? `(${activity.damage}) * 2` : activity.damage;
    const damageRoll = await new Roll(formula).evaluate({ async: true });
    const target = starshipTargetShip(encounter.starship, activity.target);
    if (!target) return ui.notifications.error("This starship action has no valid target ship.");
    const rawDamage = Number(damageRoll.total) || 0;
    const weakness = activity.damageType === "fire" ? Math.max(0, Number(target.fireWeakness) || 0) : 0;
    const totalDamage = rawDamage + weakness;
    const shieldDamage = activity.ignoresShields ? 0 : Math.min(Number(target.shields) || 0, totalDamage);
    const hullDamage = Math.max(0, totalDamage - shieldDamage);
    if (!activity.ignoresShields) target.shields = Math.max(0, Number(target.shields) - shieldDamage);
    target.hp = Math.max(0, Number(target.hp) - hullDamage);
    damageReport = `<p><strong>${esc(activity.label)}</strong> hits ${esc(target.name)} for ${rawDamage} ${esc(activity.damageType ?? "")}${weakness ? ` + ${weakness} fire weakness` : ""}. Shields absorb ${shieldDamage}; hull takes ${hullDamage} damage.</p>`;
    logEntry.details.push(`${rawDamage} ${activity.damageType ?? "damage"}; shields absorbed ${shieldDamage}; hull damage ${hullDamage}.`);
  } else if (activity.damage) {
    damageReport = `<p><strong>${esc(activity.label)}</strong> misses ${esc(starshipTargetShip(encounter.starship, activity.target)?.name ?? "the target")}.</p>`;
  }
  const priorStarshipOutcome = encounter.starship.outcome || "";
  const starshipOutcome = updateStarshipCalculatedOutcome(encounter);
  if (starshipOutcome) logEntry.details.push(starshipOutcome === "victory" ? "Starship victory." : "Starship defeat.");
  if (roll.correction) logEntry.details.push(`GM corrected outcome from ${roll.correction.originalOutcome}.`);
  finishCheckSnapshot(encounter, correctionSnapshot);
  await Store.save(encounter);
  await announceStarshipOutcome(encounter, priorStarshipOutcome);
  game.socket.emit(SOCKET, { action: "refresh" });
  const outcomeLabel = roll.manual ? `GM Adjudicated ${outcome}` : outcome;
  await ChatMessage.create({ content: `<div class="influence-chat influence-result influence-outcome-${outcomeClass}"><strong>${esc(encounter.name)} — ${esc(role.label)}</strong><p>${esc(actorName)} used ${esc(skill.label)} for ${esc(activity.label)}: <strong>${outcomeLabel}</strong>.</p>${damageReport}</div>`, style: CONST.CHAT_MESSAGE_STYLES.OOC, flags: { [MODULE_ID]: { messageKind: "result" } } });
  if (roll.correction) await ChatMessage.create({
    content: `<div class="influence-chat influence-result"><strong>Outcome Corrected</strong><p>The GM corrected ${esc(actorName)}’s ${esc(activity.label)} result from ${esc(roll.correction.originalOutcome)} to ${esc(outcome)}. The encounter now reflects the corrected result.</p></div>`,
    style: CONST.CHAT_MESSAGE_STYLES.OOC,
    flags: { [MODULE_ID]: { messageKind: "result" } }
  });
  tracker?.render({ force: false });
}

async function executeCheck(encounter, request, actor, skill, selected, dcAdjust, resolvedRoll = null) {
  const adjudicationEffects = encounter.activeEffects ?? [];
  // Outcome corrections already restored the authoritative pre-check snapshot.
  const currentEncounter = resolvedRoll?.correction ? null : Store.get(encounter.id);
  if (currentEncounter) {
    const currentEffectIds = new Set((currentEncounter.activeEffects ?? []).map((effect) => effect.id));
    currentEncounter.activeEffects.push(...adjudicationEffects.filter((effect) => !currentEffectIds.has(effect.id)));
    encounter = currentEncounter;
  }
  const npc = encounter.npcs.find((entry) => entry.id === request.npcId) ?? encounter.npcs[0];
  if (!npc) return ui.notifications.error("The influence target is no longer available.");
  if (request.type === "chase" && (!chaseObstacleAvailable(encounter, npc) || encounter.actorsActed?.[actor.id])) return cancelPendingCheck(encounter.id, request.id, "That chase obstacle or PC is no longer available.");
  // Adjudication may have been opened from a slightly older encounter copy.
  // Rebind valid configured skills to this freshly loaded record so discoveries
  // and known Influence skills mutate the version that Store.save persists.
  if (!skill.invalidAttempt && !skill.invalidDiscovery && !skill.invalidInfluence) {
    const currentSkills = request.type === "discovery" ? npc.discovery : npc.influence;
    const currentSkill = request.skillId
      ? currentSkills.find((entry) => entry.id === request.skillId)
      : currentSkills.find((entry) => entry.slug === request.skillSlug);
    if (currentSkill) skill = request.anyLore && request.skillSlug
      ? { ...currentSkill, slug: request.skillSlug, label: request.skillLabel ?? currentSkill.label, lore: true }
      : currentSkill;
  }
  const actorName = participantDisplayName(encounter, actor);
  const npcName = targetDisplayName(npc);
  const effectiveDC = Number(skill.dc) + dcAdjust;
  const breakdown = selected.map((m) => `${esc(m.label)} ${signed(Number(m.value))}`).join(", ");
  let roll = resolvedRoll;
  if (!roll) {
    const statistic = request.type === "chase" && skill.slug === "attack"
      ? starshipSimpleRangedStatistic(actor)
      : skillStatistic(actor, skill.slug, skill.label);
    if (!statistic?.roll) return ui.notifications.error(`${actor.name} has no rollable ${skill.label} statistic.`);
    const rollModifiers = selected.filter((mod) => mod.mode !== "dc").map((mod) => new game.pf2e.Modifier({
      slug: `influence-${String(mod.id).slugify()}`,
      label: mod.label,
      modifier: Number(mod.value),
      type: mod.type || "untyped"
    }));
    roll = await statistic.roll({
      dc: { value: effectiveDC, visible: false, label: `${encounter.name} — ${npcName}: ${skill.label}` },
      modifiers: rollModifiers,
      extraRollOptions: [`influence:type:${request.type}`, `influence:encounter:${encounter.id}`],
      label: `${request.type.titleCase()}: ${npcName}`,
      messageMode: request.type === "discovery" ? "blind" : "public",
      createMessage: true
    });
  }
  if (!roll) return;
  let degree = skill.invalidInfluence || (skill.invalidAttempt && request.type !== "discovery")
    ? 1
    : Number(roll.degreeOfSuccess ?? roll.options?.degreeOfSuccess);
  const originalDegree = degree;
  let edgeOwner = "";
  if (request.type === "infiltration" && degree <= 1 && !roll.correction) {
    const available = [
      ...(Number(encounter.infiltration.edgePoints.party) > 0 ? [["party", "Party Edge Points"]] : []),
      ...encounterParticipants(encounter).filter((pc) => Number(encounter.infiltration.edgePoints.byActor?.[pc.id]) > 0)
        .map((pc) => [pc.id, participantDisplayName(encounter, pc)])
    ];
    if (available.length) {
      const choice = await promptSelect(`Spend an Edge Point on ${actorName}'s ${degree === 0 ? "critical failure" : "failure"}?`, [["none", "Keep the failure"], ...available], "Apply Result");
      if (!choice) return;
      if (choice !== "none") { edgeOwner = choice; degree = 2; }
    }
  }
  const outcome = ["Critical Failure", "Failure", "Success", "Critical Success"][degree] ?? "Unknown";
  const outcomeClass = ["critical-failure", "failure", "success", "critical-success"][degree] ?? "unknown";
  const points = request.type === "research"
    ? Number(npc.awards?.[["criticalFailure", "failure", "success", "criticalSuccess"][degree]] ?? 0)
    : request.type === "infiltration"
      ? (degree >= 2 ? (degree === 3 ? 2 : 1) : 0)
      : ["influence", "chase", "skill"].includes(request.type) ? ([ -1, 0, 1, 2 ][degree] ?? 0) : 0;
  const individualSkillScoring = request.type === "skill" && encounter.skillScoringMode === "individual";
  const orderedSkill = request.type === "skill" && orderedSkillEncounter(encounter);
  const infiltration = request.type === "infiltration" ? encounter.infiltration : null;
  const previousPoints = request.type === "research" ? Number(encounter.researchPoints) : individualSkillScoring ? skillActorPoints(encounter, actor.id) : request.type === "skill" ? Number(encounter.skillPoints) : request.type === "infiltration" ? infiltrationProgress(npc, actor.id) : Number(npc.points);
  const newlyReachedInfluenceThresholds = request.type === "influence"
    ? npc.thresholds.filter((threshold) => threshold.points > previousPoints && threshold.points <= previousPoints + points)
    : [];
  const correctionSnapshot = snapshot(encounter, `${actorName} → ${npcName}: ${skill.label}`, { kind: "check" });
  if (edgeOwner === "party") encounter.infiltration.edgePoints.party -= 1;
  else if (edgeOwner) encounter.infiltration.edgePoints.byActor[edgeOwner] -= 1;
  encounter.checkLog ??= [];
  const logEntry = { id: randomID(), actorId: actor.id, actorName, npcId: npc.id, npcName, type: request.type, degree,
    skillLabel: skill.label,
    outcome: skill.invalidDiscovery
      ? `${outcome} — Invalid Discovery Skill`
      : skill.invalidAttempt
        ? `${outcome} — Unapproved ${request.type.titleCase()} Skill`
        : skill.invalidInfluence
          ? `${outcome} — Invalid Influence Skill`
          : outcome,
    phase: encounter.currentPhase, timestamp: Date.now(), detailLabel: "", details: [] };
  logEntry.correctionSnapshotId = correctionSnapshot.id;
  if (request.type === "infiltration") logEntry.edgeDecisionFinalized = true;
  if (edgeOwner) { logEntry.edgePointSpent = edgeOwner; logEntry.originalDegree = originalDegree; }
  logEntry.correctionRequestId = request.id;
  if (roll.correction) logEntry.correctedFrom = roll.correction;
  encounter.checkLog.push(logEntry);
  // A successful attempt proves this configured secret Discovery skill works,
  // so promote it to the public Discovery list for every participant.
  if (request.type === "discovery" && skill.secret && !skill.invalidDiscovery && degree >= 2) {
    skill.secret = false;
    logEntry.details.push(`Revealed Discovery Skill — ${skill.label}.`);
  }
  if (request.type === "influence" && !skill.invalidInfluence && degree >= 2) skill.known = true;
  const discoveryCount = request.type === "discovery" && !skill.invalidDiscovery && degree >= 2
    ? Math.min(degree === 3 ? 2 : 1, discoveryItems(encounter, npc, actor, encounter.discoveries?.[request.requesterId]?.npcs?.[npc.id]).length)
    : 0;
  if (discoveryCount) {
    encounter.pendingDiscoveries ??= [];
    encounter.pendingDiscoveries.push({ id: randomID(), logEntryId: logEntry.id, userId: request.requesterId, actorId: actor.id, npcId: npc.id, choices: discoveryCount });
  }
  if (request.type === "influence") npc.points = Math.max(0, npc.points + points);
  let skillWonNow = false;
  if (request.type === "skill") {
    if (orderedSkill) {
      const progress = recordOrderedSkillOutcome(encounter, npc, actor.id, degree);
      logEntry.detailLabel = "Ordered Challenge";
      logEntry.details = progress.succeeded
        ? [progress.ready ? "Success recorded. The GM can reveal the next challenge." : "Success recorded. Wait for the other PCs."]
        : [`Failure ${progress.failures} recorded.${npc.failureConsequence ? ` ${npc.failureConsequence}` : ""}`];
    } else {
      const cap = encounter.skillVictoryMode === "goal" ? encounter.skillPointGoal : Number.POSITIVE_INFINITY;
      if (individualSkillScoring) {
        encounter.skillPointsByActor[actor.id] = Math.max(0, Math.min(cap, previousPoints + points));
        encounter.skillPoints = Object.values(encounter.skillPointsByActor).reduce((total, score) => total + Number(score || 0), 0);
      } else encounter.skillPoints = Math.max(0, Math.min(cap, Number(encounter.skillPoints) + points));
      const resultingPoints = individualSkillScoring ? skillActorPoints(encounter, actor.id) : encounter.skillPoints;
      if (encounter.skillVictoryMode === "goal" && resultingPoints >= encounter.skillPointGoal) {
        encounter.skillOutcome = "victory";
        encounter.skillWinnerActorId = individualSkillScoring ? actor.id : "";
        skillWonNow = true;
        logEntry.detailLabel = "Skill Encounter";
        logEntry.details = [individualSkillScoring ? `${actorName} reached ${encounter.skillPointGoal} Skill Points.` : (encounter.victoryText || "The party achieved its goal!")];
      }
    }
  }
  let chaseWonNow = false;
  let chaseObstacleCompleted = false;
  let canceledChaseRequests = [];
  let canceledSkillRequests = [];
  if (request.type === "chase") {
    npc.points = Math.max(0, Math.min(npc.maximumPoints, Number(npc.points) + points));
    if (npc.maximumPoints && npc.points >= npc.maximumPoints) {
      chaseObstacleCompleted = true;
      const { next, won } = advanceCompletedChaseObstacle(encounter, npc);
      chaseWonNow = won;
      logEntry.detailLabel = "Chase Progress";
      logEntry.details = [encounter.chaseOutcome === "victory" ? chaseVictoryMessage(encounter) : freeChoiceChase(encounter) ? `${npcName} overcome. Choose any remaining available obstacle.` : `${npcName} overcome. Next obstacle: ${targetDisplayName(next)}.`];
    }
  }
  let infiltrationObstacleCompleted = false;
  let infiltrationObjectiveCompleted = false;
  if (request.type === "infiltration") {
    const failed = degree <= 1;
    if (npc.infiltrationScope === "individual") {
      npc.infiltrationPointsByActor[actor.id] = Math.max(0, Math.min(npc.maximumPoints, previousPoints + points));
    } else npc.points = Math.max(0, Math.min(npc.maximumPoints, previousPoints + points));
    const previousAwareness = infiltration.awareness.points;
    const gainedAwareness = failed ? (degree === 0 ? Math.max(0, Number(npc.infiltrationCriticalFailureAwareness ?? 2)) : 1) : 0;
    if (failed) infiltration.awareness.points = Math.min(infiltration.awareness.uncapped ? Infinity : infiltration.awareness.maximum, infiltration.awareness.points + gainedAwareness);
    infiltrationObstacleCompleted = infiltrationObstacleComplete(npc, actor.id);
    const objective = infiltrationObjective(encounter, npc.infiltrationObjectiveId);
    infiltrationObjectiveCompleted = infiltrationObjectiveComplete(encounter, objective, actor.id);
    logEntry.detailLabel = "Infiltration Progress";
    logEntry.details = [
      `${signed(points)} Infiltration Point${Math.abs(points) === 1 ? "" : "s"} on ${npcName}.`,
      ...(failed ? [`+${gainedAwareness} Awareness Point${gainedAwareness === 1 ? "" : "s"}.`] : []),
      ...(edgeOwner ? [`Edge Point spent by ${edgeOwner === "party" ? "the party" : participantDisplayName(encounter, game.actors.get(edgeOwner))}; failure changed to success.`] : []),
      ...(infiltrationObstacleCompleted ? [`Obstacle overcome.${infiltrationObjectiveCompleted ? ` Objective complete: ${objective?.name ?? "Current objective"}.` : ""}`] : [])
    ];
    await triggerInfiltrationComplications(encounter, { actorId: actor.id, criticalFailure: degree === 0, awareness: failed, previousAwareness });
    if (npc.infiltrationComplicationId && infiltrationObstacleCompleted) {
      const complication = infiltration.complications.find((entry) => entry.id === npc.infiltrationComplicationId);
      if (complication) complication.resolved = true;
    }
    if (infiltrationObstacleCompleted) advanceInfiltrationObstacle(encounter, actor.id, npc.id);
  }
  const newlyLostInfluenceThresholds = request.type === "influence"
    ? npc.thresholds.filter((threshold) => threshold.points <= previousPoints && threshold.points > npc.points)
    : [];
  if (request.type === "research") {
    const actorState = researchActorState(npc, actor.id);
    const sourceRoom = npc.maximumPoints ? Math.max(0, npc.maximumPoints - npc.points) : Math.max(0, points);
    const actorRoom = actorState.maximum ? Math.max(0, actorState.maximum - actorState.points) : Math.max(0, points);
    const applied = points > 0 ? Math.min(points, sourceRoom, actorRoom) : points;
    npc.points = Math.max(0, npc.points + Math.max(0, applied));
    npc.researchByActor[actor.id] ??= { points: 0, availability: "available" };
    npc.researchByActor[actor.id].points = Math.max(0, Number(npc.researchByActor[actor.id].points) + Math.max(0, applied));
    if (npc.maximumPointsPerActor && npc.researchByActor[actor.id].points >= npc.maximumPointsPerActor) npc.researchByActor[actor.id].availability = "exhausted";
    encounter.researchPoints = Math.max(0, Number(encounter.researchPoints) + applied);
    if (npc.maximumPoints && npc.points >= npc.maximumPoints) npc.availability = "exhausted";
    logEntry.detailLabel = "Discoveries Gained";
    logEntry.details = encounter.researchThresholds
      .filter((threshold) => threshold.points > previousPoints && threshold.points <= encounter.researchPoints)
      .flatMap((threshold) => [threshold.label, threshold.text, ...threshold.boons.map((boon) => boon.label)]).filter(Boolean);
  }
  if (request.type === "influence") {
    logEntry.detailLabel = newlyLostInfluenceThresholds.length ? "Boons Lost" : "Boons Gained";
    logEntry.details = (newlyLostInfluenceThresholds.length ? newlyLostInfluenceThresholds : newlyReachedInfluenceThresholds)
      .flatMap((threshold) => [threshold.label, ...threshold.boons.map((boon) => boon.label)]);
  }
  encounter.actorsActed[actor.id] = true;
  encounter.pendingChecks = (encounter.pendingChecks ?? []).filter((entry) => entry.id !== request.id);
  if (skillWonNow) {
    canceledSkillRequests = [...encounter.pendingChecks];
    encounter.pendingChecks = [];
  }
  if (chaseObstacleCompleted) {
    canceledChaseRequests = encounter.pendingChecks.filter((entry) => entry.npcId === npc.id);
    encounter.pendingChecks = encounter.pendingChecks.filter((entry) => entry.npcId !== npc.id);
  }
  for (const mod of selected.filter((m) => m.id.startsWith("boon:"))) {
    const boonId = mod.id.slice(5);
    const boon = findBoon(encounter, boonId);
    if (boon) boon.remaining = Math.max(0, (boon.remaining ?? boon.uses) - 1);
  }
  if (roll.correction) logEntry.details.push(`GM corrected outcome from ${roll.correction.originalOutcome}.`);
  finishCheckSnapshot(encounter, correctionSnapshot);
  await Store.save(encounter);
  game.socket.emit(SOCKET, { action: "refresh" });
  const resultText = request.type === "discovery"
    ? discoveryResultText(degree, discoveryCount)
    : request.type === "research"
      ? `${signed(encounter.researchPoints - previousPoints)} Research Point${Math.abs(encounter.researchPoints - previousPoints) === 1 ? "" : "s"}`
      : request.type === "chase"
        ? `${signed(points)} Chase Point${Math.abs(points) === 1 ? "" : "s"}`
      : request.type === "skill" && orderedSkill
        ? (degree >= 2 ? "Challenge success recorded" : `Challenge failure ${skillChallengeFailureCount(npc, actor.id)} recorded`)
      : request.type === "skill"
        ? `${signed((individualSkillScoring ? skillActorPoints(encounter, actor.id) : encounter.skillPoints) - previousPoints)} Skill Point${Math.abs((individualSkillScoring ? skillActorPoints(encounter, actor.id) : encounter.skillPoints) - previousPoints) === 1 ? "" : "s"}`
        : request.type === "infiltration"
          ? `${signed(infiltrationProgress(npc, actor.id) - previousPoints)} Infiltration Point${Math.abs(infiltrationProgress(npc, actor.id) - previousPoints) === 1 ? "" : "s"}${degree <= 1 ? ` · Awareness ${infiltration.awareness.points}${infiltration.awareness.uncapped ? "" : ` / ${infiltration.awareness.maximum}`}` : ""}`
        : `${signed(points)} Influence Point${Math.abs(points) === 1 ? "" : "s"}`;
  // Discovery successes need the same public outcome confirmation as any
  // other check. The subsequent discovery cards explain *what* was learned;
  // this card tells the table whether the check succeeded without exposing a
  // DC, total, or margin.
  if (request.type !== "discovery" || (!skill.invalidDiscovery && degree >= 2)) {
    const resultTitle = request.type === "discovery" ? `Discovery: ${esc(npcName)}` : `${esc(encounter.name)} — ${esc(npcName)}`;
    const actionLine = request.type === "discovery"
      ? `${esc(actorName)} used ${esc(skill.label)}.`
      : `${esc(actorName)} used ${esc(skill.label)}.${breakdown ? ` Modifiers: ${breakdown}.` : ""}${edgeOwner ? ` An Edge Point changed the failure to a success.` : ""}`;
    const outcomeLabel = roll.manual ? `GM Adjudicated ${outcome}` : outcome;
    await ChatMessage.create({
      content: `<div class="influence-chat influence-result influence-outcome-${outcomeClass}"><strong>${resultTitle}</strong><p>${actionLine}</p><p><strong>${request.type === "discovery" ? resultText : `${outcomeLabel} — ${resultText}`}</strong></p></div>`,
      style: CONST.CHAT_MESSAGE_STYLES.OOC,
      flags: { [MODULE_ID]: { messageKind: "result" } }
    });
  }
  if (roll.correction) await ChatMessage.create({
    content: `<div class="influence-chat influence-result"><strong>Outcome Corrected</strong><p>The GM corrected ${esc(actorName)}’s ${esc(request.type.titleCase())} result against ${esc(npcName)} from ${esc(roll.correction.originalOutcome)} to ${esc(outcome)}. The encounter now reflects the corrected result.</p></div>`,
    style: CONST.CHAT_MESSAGE_STYLES.OOC,
    flags: { [MODULE_ID]: { messageKind: "result" } }
  });
  if (request.type === "chase" && npc.availability === "exhausted") {
    const next = encounter.npcs.find((entry) => entry.id === encounter.activeNpcId);
    await ChatMessage.create({
      content: `<div class="influence-chat influence-result influence-reward"><strong>${encounter.chaseOutcome === "victory" ? "Chase Won" : `Obstacle Overcome — ${esc(npcName)}`}</strong><p>${esc(encounter.chaseOutcome === "victory" ? chaseVictoryMessage(encounter) : freeChoiceChase(encounter) ? "Choose any remaining available obstacle." : `Next: ${targetDisplayName(next)}`)}</p></div>`,
      style: CONST.CHAT_MESSAGE_STYLES.OOC,
      flags: { [MODULE_ID]: { messageKind: "result" } }
    });
    if (!chaseWonNow && encounter.chaseType !== "beat-clock") {
      const subjectName = String(encounter.chaseSubject?.nickname ?? "").trim() || encounter.chaseSubject?.name;
      const genericSubject = !subjectName || subjectName === "Chase Objective";
      const pursuer = encounter.chaseType === "run-away" || /pursuer/i.test(encounter.chaseSubject?.label ?? "");
      const progressMessage = pursuer
        ? `You're pulling farther ahead of ${genericSubject ? "the pursuer" : subjectName}.`
        : `You're catching up with ${genericSubject ? "the quarry" : subjectName}.`;
      await ChatMessage.create({ content: `<div class="influence-chat influence-result influence-chase-progress"><strong>Chase Progress</strong><p>${esc(progressMessage)}</p></div>`, style: CONST.CHAT_MESSAGE_STYLES.OOC, flags: { [MODULE_ID]: { messageKind: "result" } } });
    }
  }
  if (request.type === "infiltration" && infiltrationObstacleCompleted) {
    const objective = infiltrationObjective(encounter, npc.infiltrationObjectiveId);
    await ChatMessage.create({
      content: `<div class="influence-chat influence-result influence-reward"><strong>${esc(infiltrationObjectiveCompleted ? `Objective Complete — ${objective?.name ?? "Infiltration"}` : `Obstacle Overcome — ${npcName}`)}</strong><p>${esc(infiltrationObjectiveCompleted ? "The party can advance to the next objective." : "Continue working through the objective.")}</p></div>`,
      style: CONST.CHAT_MESSAGE_STYLES.OOC,
      flags: { [MODULE_ID]: { messageKind: "result" } }
    });
  }
  if (skillWonNow) {
    await ChatMessage.create({ content: `<div class="influence-chat influence-result influence-reward"><strong>Skill Encounter Won</strong><p>${individualSkillScoring ? `${esc(actorName)} reached ${encounter.skillPointGoal} Skill Points. ` : ""}${esc(encounter.victoryText || "The party achieved its goal!")}</p></div>`, style: CONST.CHAT_MESSAGE_STYLES.OOC, flags: { [MODULE_ID]: { messageKind: "result" } } });
  }
  for (const canceled of canceledChaseRequests) await notifyPendingCheck(canceled, `${npcName} was overcome before this queued check could be adjudicated.`);
  for (const canceled of canceledSkillRequests) await notifyPendingCheck(canceled, "The party reached the Skill Point goal before this queued check could be adjudicated.");
  if (chaseWonNow && encounter.victorySplashMode === "automatic") triggerVictorySplash(encounter);
  if (newlyReachedInfluenceThresholds.length && influenceRewardsAreVisible(encounter)) {
    const rewards = influenceRewardSections(newlyReachedInfluenceThresholds);
    await ChatMessage.create({
      content: `<div class="influence-chat influence-result influence-reward"><strong>Reward Earned — ${esc(npcName)}</strong>${rewards}</div>`,
      style: CONST.CHAT_MESSAGE_STYLES.OOC,
      flags: { [MODULE_ID]: { messageKind: "result" } }
    });
  }
  if (newlyLostInfluenceThresholds.length && influenceRewardsAreVisible(encounter)) {
    await ChatMessage.create({
      content: `<div class="influence-chat influence-result influence-reward-lost"><strong>Reward Lost — ${esc(npcName)}</strong><p>The party's Influence fell below a reward threshold.</p>${influenceRewardSections(newlyLostInfluenceThresholds)}</div>`,
      style: CONST.CHAT_MESSAGE_STYLES.OOC,
      flags: { [MODULE_ID]: { messageKind: "result" } }
    });
  }
  if (request.type === "discovery" && (skill.invalidDiscovery || degree < 2)) {
    await ChatMessage.create({ content: `<div class="influence-chat influence-result influence-outcome-failure influence-discovery-failure"><strong>Discovery</strong><p>${esc(actorName)} failed to learn anything new about ${esc(npcName)}.</p></div>`, flags: { [MODULE_ID]: { messageKind: "result" } } });
  }
  if (discoveryCount) await offerDiscovery(encounter, request.requesterId, discoveryCount, logEntry.id, actor.id);
  await maybePromptRoundAdvance(Store.get(encounter.id));
  tracker.render({ force: false });
}

async function offerDiscovery(encounter, userId, choices, logEntryId, actorId) {
  if (userId === game.user.id) {
    const selections = await collectDiscoveryChoices(choices, actorId, { encounterId: encounter.id, logEntryId });
    return resolveDiscovery(encounter.id, userId, selections, logEntryId);
  }
  game.socket.emit(SOCKET, { action: "discovery-offer", encounterId: encounter.id, userId, choices, logEntryId, actorId });
}

function discoveryResultText(degree, count) {
  if (!count) return `${degree === 3 ? "Critical Success" : "Success"} — All available information about this NPC has already been revealed.`;
  if (degree === 3 && count === 1) return "Critical Success — Only one piece of information remains. Use the pop-up to reveal it.";
  return degree === 3
    ? "Critical Success reveals two pieces of information about this NPC. Use the pop-up to choose the two pieces of information to reveal."
    : "Success reveals one piece of information about this NPC. Use the pop-up to choose which information to reveal.";
}

function discoveryRevealState(record, { create = false } = {}) {
  const reveals = record?.reveals ?? {};
  if (create && record) record.reveals = reveals;
  reveals.skills ??= {};
  reveals.bestByActor ??= {};
  return reveals;
}

function usableInfluenceSkills(actor, npc) {
  const trained = new Map(trainedAttemptSkills(actor, npc).map((skill) => [skill.slug, skill]));
  const configured = (npc?.influence ?? []).filter((skill) => String(skill?.slug ?? "").trim() && String(skill?.label ?? "").trim());
  return availableSkillsForActor(actor, configured, npc).flatMap((skill) => {
    const actorSkill = trained.get(skill.slug) ?? configuredSaveChoice(actor, skill);
    const modifier = actorStatisticModifier(actor, skill);
    return actorSkill && Number.isFinite(modifier) ? [{ ...skill, modifier }] : [];
  });
}

function bestInfluenceSkillsForActor(actor, npc) {
  const skills = usableInfluenceSkills(actor, npc);
  const bestScore = Math.min(...skills.map((skill) => Number(skill.dc) - skill.modifier));
  return Number.isFinite(bestScore)
    ? skills.filter((skill) => Number(skill.dc) - skill.modifier === bestScore)
    : [];
}

function bestPartyLoreSkills(encounter, npc) {
  const candidates = encounterParticipants(encounter).flatMap((actor) => bestInfluenceSkillsForActor(actor, npc)
    .filter((skill) => isLoreSkill(skill))
    .map((skill) => ({ actor, skill, score: Number(skill.dc) - skill.modifier })));
  const bestScore = Math.min(...candidates.map((candidate) => candidate.score));
  return Number.isFinite(bestScore) ? candidates.filter((candidate) => candidate.score === bestScore) : [];
}

function discoveryChoiceOptions(encounter, npc, actor, record) {
  const reveals = discoveryRevealState(record);
  const secret = npc?.discovery?.find((skill) => skill.secret);
  const nonLore = (npc?.influence ?? []).filter((skill) => !skill.lore && String(skill?.slug ?? "").trim() && String(skill?.label ?? "").trim());
  const low = nonLore.toSorted((a, b) => Number(a.dc) - Number(b.dc))[0];
  const high = nonLore.toSorted((a, b) => Number(b.dc) - Number(a.dc))[0];
  const skillChoices = trainedSkillChoicesWithPerception(actor)
    .filter((skill) => !reveals.skills?.[skill.slug]);
  const bestOptions = bestInfluenceSkillsForActor(actor, npc);
  const partyLoreOptions = bestPartyLoreSkills(encounter, npc);
  const options = [];
  if (secret && !reveals.secret) options.push(["secret", "Secret Discovery skill"]);
  if (low && !low.known) options.push(["low", "Lowest non-Lore Influence DC"]);
  if (high && !high.known) options.push(["high", "Highest non-Lore Influence DC"]);
  if (skillChoices.length) options.push(["skill", "Whether a specific skill is usable"]);
  if (npc?.weakness && !reveals.weakness) options.push(["weakness", "NPC weakness"]);
  if (npc?.strength && !reveals.strength) options.push(["strength", "NPC strength"]);
  if (bestOptions.length && !reveals.bestByActor?.[actor?.id]) options.push(["my-best", "My best Influence option"]);
  if (partyLoreOptions.length && !reveals.partyLore) options.push(["party-lore", "Best party Lore option"]);
  return { options, skillChoices };
}

function discoveryItems(encounter, npc, actor, record) {
  const { options, skillChoices } = discoveryChoiceOptions(encounter, npc, actor, record);
  return [
    ...options.filter(([choice]) => choice !== "skill").map(([choice, label]) => ({ choice, named: "", label })),
    ...skillChoices.map(({ slug, label }) => ({ choice: "skill", named: slug, label }))
  ];
}

function validDiscoverySelections(items, required, selections) {
  if (!Array.isArray(selections) || !required || selections.length !== required) return false;
  const available = new Set(items);
  return selections.every(selection => available.delete(items.find(item =>
    item.choice === selection?.choice && item.named === (selection?.named ?? ""))));
}

async function promptDiscoveryPair(name, items) {
  const rows = items.map(({ label, choice }, index) => {
    const heading = choice === "skill" && items[index - 1]?.choice !== "skill"
      ? '<h4>Can I use this skill to Influence this NPC?</h4>' : "";
    return `${heading}<label><input type="checkbox" name="discovery" value="${index}"> ${esc(label)}</label>`;
  });
  const selected = root => Array.from(root.querySelectorAll('input[name="discovery"]:checked'), input => {
    const { choice, named } = items[Number(input.value)];
    return { choice, named };
  });
  const result = await DialogV2.wait({
    window: { title: `Critical Success — ${name}` }, rejectClose: false, position: { width: 450 },
    content: `<div class="influence-discovery-picker"><p>Choose two discoveries about <strong>${esc(name)}</strong>.</p>
      <div class="discovery-options">${rows.join("")}</div><strong aria-live="polite">0 of 2 selected</strong></div>`,
    render: (_event, app) => {
      const root = app.element;
      const update = () => {
        const count = selected(root).length;
        root.querySelector('[aria-live="polite"]').textContent = `${count} of 2 selected`;
        root.querySelector('button[data-action="reveal"]').disabled = count !== 2;
        for (const input of root.querySelectorAll('input[name="discovery"]')) input.disabled = count >= 2 && !input.checked;
      };
      root.querySelector(".discovery-options").addEventListener("change", update);
      update();
    },
    buttons: [
      { action: "reveal", label: "Reveal both", default: true, callback: (_event, button) => selected(button.form) },
      { action: "cancel", label: "Cancel", callback: () => [] }
    ]
  });
  return validDiscoverySelections(items, 2, result) ? result : [];
}

async function collectDiscoveryChoices(choices, actorId, { encounterId = Store.activeId(), logEntryId = "", userId = game.user.id } = {}) {
  const actor = game.actors.get(actorId);
  const encounter = Store.get(encounterId);
  const pending = encounter?.pendingDiscoveries?.find(entry => entry.logEntryId === logEntryId && entry.userId === userId);
  const logEntry = encounter?.checkLog?.find(entry => entry.id === logEntryId);
  const npc = encounter?.npcs?.find(entry => entry.id === (pending?.npcId ?? logEntry?.npcId));
  if (!actor || !npc) return [];
  const record = encounter.discoveries?.[userId]?.npcs?.[npc.id];
  const items = discoveryItems(encounter, npc, actor, record);
  if (!items.length) return [];
  if (choices === 2 && items.length >= 2) return promptDiscoveryPair(targetDisplayName(npc), items);
  const { options, skillChoices } = discoveryChoiceOptions(encounter, npc, actor, record);
  const choice = await promptSelect(choices === 2 ? "Discovery — One option remaining" : "Discovery", options);
  if (!choice) return [];
  const named = choice === "skill" ? await promptSelect("Which trained skill do you ask about?", skillChoices.map(skill => [skill.slug, skill.label]), "Choose Skill") : "";
  return choice === "skill" && !named ? [] : [{ choice, named }];
}

async function resolveDiscovery(encounterId, userId, selections, logEntryId) {
  if (!game.user.isGM) return;
  const encounter = Store.get(encounterId);
  if (!encounter) return;
  const logEntry = encounter.checkLog?.find((entry) => entry.id === logEntryId);
  const pending = encounter.pendingDiscoveries?.find((entry) => entry.logEntryId === logEntryId && entry.userId === userId);
  if (!pending) return;
  const npc = encounter.npcs.find((entry) => entry.id === (pending.npcId ?? logEntry?.npcId));
  if (!npc) return;
  const npcName = targetDisplayName(npc);
  const secret = npc.discovery.find((s) => s.secret);
  const nonLore = npc.influence.filter((skill) => !skill.lore && String(skill?.slug ?? "").trim() && String(skill?.label ?? "").trim());
  const low = nonLore.toSorted((a, b) => a.dc - b.dc)[0];
  const high = nonLore.toSorted((a, b) => b.dc - a.dc)[0];
  encounter.discoveries[userId] ??= { npcs: {} };
  encounter.discoveries[userId].npcs ??= {};
  encounter.discoveries[userId].npcs[npc.id] ??= { facts: [], secretSkill: false };
  const discoveryRecord = encounter.discoveries[userId].npcs[npc.id];
  const reveals = discoveryRevealState(discoveryRecord, { create: true });
  const actor = game.actors.get(pending.actorId ?? logEntry?.actorId);
  if (!actor) return;
  // Validate both questions against the same snapshot before revealing either.
  const items = discoveryItems(encounter, npc, actor, discoveryRecord);
  if (!validDiscoverySelections(items, Math.min(pending.choices, items.length), selections)) return;
  const learned = [];
  for (const { choice, named } of selections) {
    let fact = "";
    if (choice === "secret") { fact = secret ? `Secret Discovery Skill — ${secret.label}` : "No secret Discovery skill is configured."; discoveryRecord.secretSkill = !!secret; reveals.secret = true; }
    if (choice === "low") { fact = low ? `Lowest non-Lore DC — ${low.label}` : "No non-Lore Influence skill is configured."; if (low) low.known = true; reveals.low = true; }
    if (choice === "high") { fact = high ? `Highest non-Lore DC — ${high.label}` : "No non-Lore Influence skill is configured."; if (high) high.known = true; reveals.high = true; }
    if (choice === "weakness") { fact = `${npc.weakness.label}: ${npc.weakness.description}`; reveals.weakness = true; }
    if (choice === "strength") { fact = `${npc.strength.label}: ${npc.strength.description}`; reveals.strength = true; }
    if (choice === "skill") {
      const askedChoice = items.find(item => item.choice === "skill" && item.named === named);
      if (!askedChoice) continue;
      const askedLabel = askedChoice.label;
      const found = npc.influence.find((s) => s.slug === named);
      fact = found ? `${found.label} can influence ${npcName}.` : `${askedLabel} is not among ${npcName}'s listed Influence skills.`;
      if (found) found.known = true;
      reveals.skills[named] = true;
    }
    if (choice === "my-best") {
      const best = bestInfluenceSkillsForActor(actor, npc);
      if (!best.length) continue;
      fact = `${participantDisplayName(encounter, actor)}'s best Influence option — ${best.map((skill) => skill.label).join(" or ")}.`;
      reveals.bestByActor[actor.id] = true;
    }
    if (choice === "party-lore") {
      const best = bestPartyLoreSkills(encounter, npc);
      if (!best.length) continue;
      fact = `Best party Lore option — ${best.map(({ actor: owner, skill }) => `${skill.label} (${participantDisplayName(encounter, owner)})`).join(" or ")}.`;
      reveals.partyLore = true;
    }
    discoveryRecord.facts.push(fact);
    learned.push(fact);
    await ChatMessage.create({
      content: `<div class="influence-chat influence-discovery-reveal"><strong>Discovery: ${esc(npcName)}</strong><p>${esc(fact)}</p></div>`,
      whisper: [userId, ...ChatMessage.getWhisperRecipients("GM").map((u) => u.id)],
      flags: { [MODULE_ID]: { messageKind: "discovery-reveal" } }
    });
  }
  if (!learned.length) return;
  if (logEntry) Object.assign(logEntry, { detailLabel: "Learned", details: [...(logEntry.details ?? []), ...learned] });
  encounter.pendingDiscoveries = encounter.pendingDiscoveries.filter(entry => entry.id !== pending.id);
  await Store.save(encounter);
  game.socket.emit(SOCKET, { action: "refresh", userId });
  tracker?.render({ force: false });
}

async function resumePendingDiscoveries() {
  if (game.user.isGM) return;
  const encounter = Store.get();
  const pending = (encounter?.pendingDiscoveries ?? []).filter((entry) => entry.userId === game.user.id);
  for (const entry of pending) {
    const selections = await collectDiscoveryChoices(entry.choices, entry.actorId, { encounterId: encounter.id, logEntryId: entry.logEntryId });
    if (selections.length) game.socket.emit(SOCKET, { action: "discovery-selection", encounterId: encounter.id, userId: game.user.id, selections, logEntryId: entry.logEntryId });
  }
}

async function promptNumber(title, value) {
  const result = await DialogV2.prompt({ window: { title }, rejectClose: false, content: `<input type="number" name="value" value="${value}">`,
    buttons: [{ action: "cancel", label: "Cancel", callback: () => false }],
    ok: { label: "Apply", callback: (_event, button) => Number(button.form.elements.value.value) } });
  return result === false ? null : result;
}
async function promptSelect(title, options, confirmLabel = "Reveal") {
  const result = await DialogV2.prompt({ window: { title }, rejectClose: false, content: `<select name="value">${options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("")}</select>`,
    buttons: [{ action: "cancel", label: "Cancel", callback: () => false }],
    ok: { label: confirmLabel, callback: (_event, button) => button.form.elements.value.value } });
  return result === false ? null : result;
}

async function triggerInfiltrationComplications(encounter, { actorId = "", criticalFailure = false, awareness = false, manual = false, previousAwareness = 0 } = {}) {
  const infiltration = encounter.infiltration;
  let candidates = infiltration.complications.flatMap((complication) => {
    const interval = Number(complication.repeatInterval) || 0;
    if (manual || (complication.triggered && !interval)) return [];
    if (criticalFailure && complication.trigger === "criticalFailure") return [complication];
    if (!awareness || complication.trigger !== "awareness") return [];
    if (interval) {
      const crossings = Math.max(0, Math.floor(infiltration.awareness.points / interval) - Math.floor(previousAwareness / interval));
      return Array.from({ length: crossings }, () => complication);
    }
    return infiltration.awareness.points >= complication.awarenessPoints ? [complication] : [];
  });
  if (manual) {
    const options = infiltration.complications.filter((complication) => !complication.triggered || complication.repeatInterval > 0).map((complication) => [complication.id, complication.name]);
    if (!options.length) return ui.notifications.info("All configured complications have already been triggered.");
    const selected = await promptSelect("Trigger Complication", options, "Trigger");
    candidates = selected ? infiltration.complications.filter((complication) => complication.id === selected) : [];
  }
  for (const complication of candidates) {
    if (!complication.repeatInterval) complication.triggered = true;
    let assignedActorId = actorId;
    if (complication.scope !== "triggering") {
      const options = encounterParticipants(encounter).map((actor) => [actor.id, participantDisplayName(encounter, actor)]);
      assignedActorId = options.length ? await promptSelect(`Assign ${complication.name}`, options, "Assign") : "";
      if (!assignedActorId) {
        complication.triggered = false;
        continue;
      }
    }
    complication.assignedActorId = assignedActorId;
    if (complication.resolution === "narrative") {
      complication.resolved = true;
      await ChatMessage.create({
        content: `<div class="influence-chat influence-result"><strong>Complication — ${esc(complication.name)}</strong><p>${esc(complication.description || "The GM resolves this complication narratively.")}</p></div>`,
        whisper: ChatMessage.getWhisperRecipients("GM"), style: CONST.CHAT_MESSAGE_STYLES.OOC
      });
      continue;
    }
    const objective = infiltrationActorObjective(encounter, assignedActorId);
    const obstacle = {
      id: randomID(), name: complication.name, image: complication.image || DEFAULT_CHALLENGE_IMAGE, actorId: "", points: 0,
      maximumPoints: complication.points, baseMaximumPoints: complication.points, availability: "available", requirements: complication.description,
      background: complication.description, appearance: "", personality: "", discovery: [], influence: deepClone(complication.checks), thresholds: [],
      infiltrationObjectiveId: objective?.id ?? infiltration.objectives[0]?.id ?? "", infiltrationScope: "group", infiltrationPointsByActor: {}, infiltrationNarrativeOnly: false,
      infiltrationComplicationId: complication.id, infiltrationAssignedActorId: assignedActorId
    };
    encounter.npcs.push(obstacle);
    complication.runtimeObstacleId = obstacle.id;
    encounter.activeNpcId = obstacle.id;
    await ChatMessage.create({
      content: `<div class="influence-chat influence-result"><strong>Complication — ${esc(complication.name)}</strong><p>${esc(participantDisplayName(encounter, game.actors.get(assignedActorId)))} must resolve it before the current objective is complete.</p></div>`,
      whisper: ChatMessage.getWhisperRecipients("GM"), style: CONST.CHAT_MESSAGE_STYLES.OOC
    });
  }
}

async function adjustInfiltrationResource(encounterId) {
  const encounter = Store.get(encounterId);
  if (!game.user.isGM || encounter?.subsystemType !== "infiltration") return;
  const participants = encounterParticipants(encounter);
  const options = [
    ["awareness", "Awareness Points"],
    ["party", "Party Edge Points"],
    ...participants.map((actor) => [actor.id, `${participantDisplayName(encounter, actor)}'s Edge Points`])
  ];
  const resource = await promptSelect("Adjust Infiltration Resource", options, "Next");
  if (!resource) return;
  const current = resource === "awareness" ? encounter.infiltration.awareness.points : resource === "party"
    ? encounter.infiltration.edgePoints.party : Number(encounter.infiltration.edgePoints.byActor?.[resource]) || 0;
  const value = await promptNumber(`Set ${options.find(([id]) => id === resource)?.[1] ?? "Resource"}`, current);
  if (value === null) return;
  snapshot(encounter, "Adjust Infiltration Resource");
  if (resource === "awareness") {
    encounter.infiltration.awareness.points = Math.min(encounter.infiltration.awareness.uncapped ? Infinity : encounter.infiltration.awareness.maximum, Math.max(0, value));
    await triggerInfiltrationComplications(encounter, { awareness: true, previousAwareness: current });
  }
  else if (resource === "party") encounter.infiltration.edgePoints.party = Math.max(0, value);
  else encounter.infiltration.edgePoints.byActor[resource] = Math.max(0, value);
  await Store.save(encounter);
  game.socket.emit(SOCKET, { action: "refresh" });
  tracker?.render({ force: true });
}

async function spendInfiltrationEdgePoint(encounterId) {
  if (!game.user.isGM) return;
  const encounter = Store.get(encounterId);
  if (!encounter || encounter.subsystemType !== "infiltration" || encounter.status !== "active") return;
  const eligible = encounter.checkLog.filter((entry) => entry.type === "infiltration" && [0, 1].includes(Number(entry.degree)) && !entry.edgePointSpent && !entry.edgeDecisionFinalized);
  if (!eligible.length) return ui.notifications.info("There are no unresolved failed Infiltration checks that can be converted with an Edge Point.");
  const participants = encounterParticipants(encounter);
  const ownerOptions = [
    ...(Number(encounter.infiltration.edgePoints.party) > 0 ? [["party", `Party Edge Points (${encounter.infiltration.edgePoints.party})`]] : []),
    ...participants.filter((actor) => Number(encounter.infiltration.edgePoints.byActor?.[actor.id]) > 0)
      .map((actor) => [actor.id, `${participantDisplayName(encounter, actor)} (${encounter.infiltration.edgePoints.byActor[actor.id]})`])
  ];
  if (!ownerOptions.length) return ui.notifications.warn("No Edge Points are available.");
  const result = await DialogV2.prompt({
    window: { title: "Spend Edge Point" },
    content: `<div class="form-group"><label>Failed Check</label><select name="log">${eligible.map((entry) => `<option value="${entry.id}">${esc(entry.actorName)} — ${esc(entry.npcName)}: ${esc(entry.skillLabel)} (${esc(entry.outcome)})</option>`).join("")}</select></div><div class="form-group"><label>Spend From</label><select name="owner">${ownerOptions.map(([id, label]) => `<option value="${id}">${esc(label)}</option>`).join("")}</select></div><p class="hint">This changes the selected failure to a Success, applies +1 IP, and removes the Awareness caused by that failed check.</p>`,
    ok: { label: "Spend Edge Point", callback: (_event, button) => ({ logId: button.form.elements.log.value, owner: button.form.elements.owner.value }) }
  });
  if (!result) return;
  const entry = encounter.checkLog.find((candidate) => candidate.id === result.logId);
  const obstacle = encounter.npcs.find((candidate) => candidate.id === entry?.npcId);
  if (!entry || !obstacle || entry.edgePointSpent) return ui.notifications.warn("That check can no longer be changed with an Edge Point.");
  const originalDegree = Number(entry.degree);
  if (![0, 1].includes(originalDegree)) return ui.notifications.warn("Edge Points can only improve a failure or critical failure.");
  snapshot(encounter, `Spend Edge Point: ${entry.actorName}`);
  if (result.owner === "party") encounter.infiltration.edgePoints.party = Math.max(0, Number(encounter.infiltration.edgePoints.party) - 1);
  else encounter.infiltration.edgePoints.byActor[result.owner] = Math.max(0, Number(encounter.infiltration.edgePoints.byActor?.[result.owner]) - 1);
  if (obstacle.infiltrationScope === "individual") obstacle.infiltrationPointsByActor[entry.actorId] = Math.min(obstacle.maximumPoints, infiltrationProgress(obstacle, entry.actorId) + 1);
  else obstacle.points = Math.min(obstacle.maximumPoints, Number(obstacle.points) + 1);
  if (obstacle.infiltrationComplicationId && infiltrationObstacleComplete(obstacle, entry.actorId)) {
    const complication = encounter.infiltration.complications.find((candidate) => candidate.id === obstacle.infiltrationComplicationId);
    if (complication) complication.resolved = true;
  }
  if (infiltrationObstacleComplete(obstacle, entry.actorId)) advanceInfiltrationObstacle(encounter, entry.actorId, obstacle.id);
  encounter.infiltration.awareness.points = Math.max(0, encounter.infiltration.awareness.points - (originalDegree === 0 ? 2 : 1));
  entry.degree = 2;
  entry.outcome = "Success — Edge Point";
  entry.edgePointSpent = result.owner;
  entry.detailLabel = "Edge Point";
  entry.details = [...(entry.details ?? []), `Edge Point spent by ${result.owner === "party" ? "the party" : participantDisplayName(encounter, game.actors.get(result.owner))}. Failure changed to Success.`];
  await Store.save(encounter);
  await ChatMessage.create({
    content: `<div class="influence-chat influence-result influence-outcome-success"><strong>Edge Point Spent</strong><p>${esc(entry.actorName)}'s check against ${esc(entry.npcName)} is changed to <strong>Success</strong>. +1 Infiltration Point.</p></div>`,
    style: CONST.CHAT_MESSAGE_STYLES.OOC,
    flags: { [MODULE_ID]: { messageKind: "result" } }
  });
  game.socket.emit(SOCKET, { action: "refresh" });
  tracker?.render({ force: true });
}

let tracker;

function renderTracker(force = true) {
  if (!tracker || tracker.state === ApplicationV2.RENDER_STATES.CLOSING) tracker = new InfluenceTracker();
  return tracker.render({ force });
}

function refreshTrackerForEncounterState({ reopen = true } = {}) {
  const encounter = Store.get();
  if (encounter?.status === "active" && (reopen || tracker?.rendered)) return tracker?.render({ force: true });
  return tracker?.close();
}
Hooks.once("init", () => {
  const sidebarTabs = CONFIG.ui.sidebar.TABS;
  const influenceTab = { tooltip: "Influence Encounter", icon: "fa-solid fa-comments" };
  const orderedTabs = [];
  for (const [key, value] of Object.entries(sidebarTabs)) {
    orderedTabs.push([key, value]);
    if (key === "journal") orderedTabs.push(["influenceEncounters", influenceTab]);
  }
  if (!orderedTabs.some(([key]) => key === "influenceEncounters")) orderedTabs.push(["influenceEncounters", influenceTab]);
  for (const key of Object.keys(sidebarTabs)) delete sidebarTabs[key];
  Object.assign(sidebarTabs, Object.fromEntries(orderedTabs));
  game.settings.register(MODULE_ID, SETTINGS.encounters, { scope: "world", config: false, type: Object, default: {} });
  game.settings.register(MODULE_ID, SETTINGS.active, { scope: "world", config: false, type: String, default: "" });
  game.settings.register(MODULE_ID, SETTINGS.folders, { scope: "world", config: false, type: Array, default: [] });
  game.settings.register(MODULE_ID, SETTINGS.storageVersion, { scope: "world", config: false, type: Number, default: 1 });
  game.settings.register(MODULE_ID, SETTINGS.selections, { scope: "client", config: false, type: Object, default: {} });
  game.settings.register(MODULE_ID, SETTINGS.showProgressClocks, {
    name: "Show Global Progress Clocks",
    hint: "Show clocks from the optional Global Progress Clocks module on this client. This does not affect other users.",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    requiresReload: false,
    onChange: applyProgressClockVisibility
  });
  game.settings.register(MODULE_ID, SETTINGS.highlightOnActivation, {
    name: "Guide participants to the encounter control",
    hint: "When Remote Highlight UI is active, spotlight the left canvas Influence Encounter control for owners of participating PCs when an encounter is activated or resumed.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    restricted: true,
    requiresReload: false
  });
  game.settings.register(MODULE_ID, SETTINGS.manualMode, {
    name: "Manual Mode — Influence Encounters",
    hint: "Player panels become information-only. Players roll at the table while the GM records results manually.",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
    restricted: true,
    requiresReload: false,
    onChange: () => refreshTrackerForEncounterState()
  });
  game.settings.register(MODULE_ID, SETTINGS.manualModeAll, {
    name: "Manual Mode — All Encounter Types",
    hint: "Overrides the individual Manual Mode settings. Players roll at the table while the GM records results manually.",
    scope: "world", config: true, type: Boolean, default: false, restricted: true, requiresReload: false,
    onChange: () => refreshTrackerForEncounterState()
  });
  for (const [setting, name] of [
    [SETTINGS.manualModeResearch, "Research Encounters"],
    [SETTINGS.manualModeChase, "Chase Encounters"],
    [SETTINGS.manualModeSkill, "Skill Encounters"],
    [SETTINGS.manualModeInfiltration, "Infiltration Encounters"],
    [SETTINGS.manualModeStarship, "Starship Encounters"]
  ]) {
    game.settings.register(MODULE_ID, setting, {
      name: `Manual Mode — ${name}`,
      hint: "Players roll at the table while the GM records results manually.",
      scope: "world", config: true, type: Boolean, default: false, restricted: true, requiresReload: false,
      onChange: () => refreshTrackerForEncounterState()
    });
  }
  foundry.applications.handlebars.loadTemplates([
    `modules/${MODULE_ID}/templates/trait-fields.hbs`,
    `modules/${MODULE_ID}/templates/sidebar.hbs`,
    `modules/${MODULE_ID}/templates/tracker.hbs`,
    `modules/${MODULE_ID}/templates/starship-tracker.hbs`
  ]);
});

// User permissions are not reliable during `init`; select the GM's native
// directory versus the player's active-encounter summary once Foundry has
// established the client user, before UI construction.
Hooks.once("setup", () => {
  CONFIG.ui.influenceEncounters = game.user?.isGM ? InfluenceSidebar : InfluencePlayerSidebar;
});

Hooks.once("ready", async () => {
  await migrateEncounterStorage();
  applyProgressClockVisibility();
  const orphanedActiveId = Store.activeId();
  if (game.user.isGM && orphanedActiveId && !Store.get(orphanedActiveId)) await Store.setActive("");
  tracker = new InfluenceTracker();
  game.socket.on(SOCKET, (payload) => {
    if (payload.action === "check-request" && game.user.isGM && game.users.activeGM?.id === game.user.id) receiveCheckRequest(payload);
    if (payload.action === "player-roll-approved" && payload.userId === game.user.id) {
      ui.notifications.info("Your check was approved. Rolling it now.");
      openApprovedPlayerRoll(payload).catch((error) => console.error(`${MODULE_ID} | Could not roll approved check`, error));
      refreshTrackerForEncounterState();
    }
    if (payload.action === "player-roll-recorded" && game.user.isGM && game.users.activeGM?.id === game.user.id) receivePlayerRoll(payload);
    if (payload.action === "player-roll-submit" && game.user.isGM && game.users.activeGM?.id === game.user.id) resolveSubmittedPlayerRoll(payload);
    if (payload.action === "starship-role" && game.user.isGM && game.users.activeGM?.id === game.user.id) assignStarshipRole(payload);
    if (payload.action === "starship-action-selection" && game.user.isGM && game.users.activeGM?.id === game.user.id) saveStarshipActionSelection(payload);
    if (payload.action === "manual-starship-action" && game.user.isGM && game.users.activeGM?.id === game.user.id) receiveManualStarshipAction(payload);
    if (payload.action === "check-request-status" && payload.userId === game.user.id) ui.notifications.info(payload.message);
    if (payload.action === "discovery-offer" && payload.userId === game.user.id) {
      collectDiscoveryChoices(payload.choices, payload.actorId, { encounterId: payload.encounterId, logEntryId: payload.logEntryId })
        .then((selections) => game.socket.emit(SOCKET, { action: "discovery-selection", encounterId: payload.encounterId, userId: game.user.id, selections, logEntryId: payload.logEntryId }));
    }
    if (payload.action === "discovery-selection" && game.user.isGM && game.users.activeGM?.id === game.user.id) resolveDiscovery(payload.encounterId, payload.userId, payload.selections, payload.logEntryId);
    if (payload.action === "progress-clock-refresh") progressClockDatabase()?.refresh?.();
    if (payload.action === "open-encounter" && (!payload.userIds || payload.userIds.includes(game.user.id))) setTimeout(() => renderTracker(true), 150);
    if (payload.action === "close-encounter" && (!payload.encounterId || payload.encounterId === Store.activeId())) tracker?.close();
    if (payload.action === "victory-splash") {
      const encounter = Store.get(payload.encounterId);
      if (encounter?.chaseOutcome === "victory") showVictorySplash(encounter);
    }
    if (payload.action === "refresh" && (!payload.userId || payload.userId === game.user.id)) {
      refreshTrackerForEncounterState({ reopen: false });
      renderCinematicHud();
      renderInfluenceSidebar();
    }
  });
  game[MODULE_ID] = { open: () => renderTracker(true), manage: () => new EncounterManager().render({ force: true }), Store };
  setTimeout(() => { renderInfluenceSidebar(); renderCinematicHud(); }, 250);
  setTimeout(() => { const active = Store.get(); if (active?.status === "active") renderTracker(true); }, 350);
  setTimeout(() => resumePendingDiscoveries(), 500);
});

function markInfluenceChatMessage(message, html) {
  let kind = message.getFlag(MODULE_ID, "messageKind");
  if (!kind && message.whisper?.length && /<strong>Discovery:/i.test(message.content ?? "")) kind = "discovery-reveal";
  if (!kind && /influence-result/.test(message.content ?? "")) kind = "result";
  if (!kind) return;
  html.classList.add(`influence-${kind}-message`);
}
Hooks.on("renderChatMessageHTML", markInfluenceChatMessage);

// PF2e replaces a ChatMessage when a player spends a Hero Point. Keep the
// module's pending-check link on the replacement through public document hooks
// instead of replacing or monkey-patching the system's reroll workflow.
const pendingRerollRequests = new Map();

function chatMessageAuthorId(message) {
  return message?.author?.id ?? message?.user?.id ?? message?.user ?? message?.speaker?.user ?? "";
}

function rollMessageOptions(message) {
  const options = message?.flags?.pf2e?.context?.options ?? message?.getFlag?.("pf2e", "context")?.options ?? [];
  return Array.isArray(options) ? options : options instanceof Set ? [...options] : Object.values(options ?? {});
}

function pendingCheckIdFromMessage(message) {
  return message?.getFlag?.(MODULE_ID, "pendingCheckId")
    ?? rollMessageOptions(message).find((option) => String(option).startsWith("influence:pending:"))?.split(":").at(-1)
    ?? "";
}

function hasFortuneReplacement(message) {
  if ((message?.rolls?.length ?? 0) > 1) return true;
  if (rollMessageOptions(message).some((option) => String(option).startsWith("check:reroll"))) return true;
  return (message?.flags?.pf2e?.modifiers ?? []).some((modifier) => modifier?.slug === "hero-bonus-points");
}

async function trackPlayerRollMessage(message, requestId, { autoSubmit = false } = {}) {
  if (!requestId) return;
  // A Fortune reroll can keep the original card's author (often the GM in a
  // GM-test flow) even though the player who owns the pending check clicks it.
  // The pending-check ID and actor are the authoritative link, not authorship.
  // Only its author attempts to persist a missing flag; other clients can still
  // report a roll already linked through PF2e's context options.
  if (message.getFlag(MODULE_ID, "pendingCheckId") !== requestId && chatMessageAuthorId(message) === game.user.id) {
    await message.setFlag(MODULE_ID, "pendingCheckId", requestId);
  }
  // PF2e keeps a Hero Point reroll on the original card and appends the
  // replacement roll. The final roll is always the last roll on that card.
  const roll = message.rolls?.at(-1);
  const total = Number(roll?.total);
  const degree = Number(roll?.degreeOfSuccess ?? roll?.options?.degreeOfSuccess);
  if (!Number.isFinite(total) || ![0, 1, 2, 3].includes(degree)) return;
  // A Hero Point replacement can be created while the active tracker is
  // re-rendering. Resolve by the pending request itself rather than relying
  // on the active-encounter setting being available at this exact moment.
  const encounter = Object.values(Store.all()).find((entry) =>
    entry?.pendingChecks?.some((pending) => pending.id === requestId)
  ) ?? null;
  const request = encounter?.pendingChecks?.find((entry) => entry.id === requestId);
  if (!request || request.requesterId !== game.user.id) return;
  const actorId = message.actor?.id ?? message.speaker?.actor;
  if (actorId && request.actorId && actorId !== request.actorId) return;
  return reportPlayerRoll({ encounterId: encounter.id, requestId, userId: game.user.id, total, degree, messageId: message.id, recordedAt: Number(message.timestamp) || Date.now(), autoSubmit });
}

Hooks.on("preDeleteChatMessage", (message) => {
  if (chatMessageAuthorId(message) !== game.user.id) return;
  const requestId = pendingCheckIdFromMessage(message);
  if (requestId) pendingRerollRequests.set(message.actor?.id ?? message.speaker?.actor, requestId);
});

Hooks.on("createChatMessage", (message) => {
  const actorId = message.actor?.id ?? message.speaker?.actor;
  const fortuneReplacement = hasFortuneReplacement(message);
  const requestId = pendingCheckIdFromMessage(message)
    || (fortuneReplacement ? pendingRerollRequests.get(actorId) : "");
  if (!requestId) return;
  pendingRerollRequests.delete(actorId);
  trackPlayerRollMessage(message, requestId, { autoSubmit: fortuneReplacement });
});

Hooks.on("updateChatMessage", (message, changed) => {
  const requestId = pendingCheckIdFromMessage(message);
  // PF2e can record Rewrite Fate as a context/flag update on the existing
  // card without including `rolls` in the changed payload. Once the message
  // itself identifies a Fortune replacement, finalize it regardless of which
  // message field carried that update.
  const fortuneReplacement = hasFortuneReplacement(message);
  if (requestId && (changed.rolls || fortuneReplacement)) {
    trackPlayerRollMessage(message, requestId, { autoSubmit: fortuneReplacement });
  }
});

Hooks.on("canvasReady", () => { renderInfluenceSidebar(); renderCinematicHud(); });

// A socket notification can arrive before Foundry has synchronized a changed
// world setting to another client. Refresh from the Setting update itself so
// player pickers use the saved encounter data, not a just-stale local copy.
Hooks.on("updateSetting", (setting) => {
  if (setting.namespace !== MODULE_ID || ![
    SETTINGS.encounters, SETTINGS.active, SETTINGS.storageVersion,
    ...Object.values(MANUAL_MODE_SETTING_BY_TYPE), SETTINGS.manualModeAll
  ].includes(setting.key)) return;
  renderInfluenceSidebar();
  // Encounter record writes happen for every editor save. They update the
  // sidebar data, but must never open a tracker the user deliberately closed.
  refreshTrackerForEncounterState({ reopen: false });
  if (setting.key !== SETTINGS.encounters) renderCinematicHud();
});

for (const hook of ["createJournalEntry", "updateJournalEntry", "deleteJournalEntry", "createFolder", "updateFolder", "deleteFolder"]) {
  Hooks.on(hook, (document) => {
    const relevant = document?.documentName === "JournalEntry"
      ? encounterRecordFlag(document)
      : document?.type === "JournalEntry" && (document.getFlag(MODULE_ID, "encounterFolder") || document.getFlag(MODULE_ID, "encounterRoot"));
    if (!relevant) return;
    renderInfluenceSidebar();
    // Journal CRUD is persistence plumbing, not an instruction to reopen the
    // active encounter panel.
    refreshTrackerForEncounterState({ reopen: false });
    if (document?.documentName === "JournalEntry" && document.getFlag(MODULE_ID, "encounterId") === Store.activeId()) renderCinematicHud();
  });
}

Hooks.on("getSceneControlButtons", (controls) => {
  const tokenTools = controls.tokens?.tools;
  if (!tokenTools || tokenTools["influence-encounter"]) return;
  tokenTools["influence-encounter"] = {
    name: "influence-encounter",
    title: "Influence Encounter",
    icon: "fa-solid fa-comments",
    order: Object.keys(tokenTools).length,
    button: true,
    visible: true,
    // A scene-control button is an entry point, not merely a repaint hint.
    // `render(false)` is a no-op when the tracker has not already been opened.
    onChange: () => renderTracker(true)
  };
});

Hooks.on("influenceEncounterUpdated", (id) => {
  // The directory must refresh for draft encounters too, not only the active one.
  renderInfluenceSidebar();
  if (id === Store.activeId() && tracker?.rendered) {
    tracker.render({ force: false });
    renderCinematicHud();
    if (game.user.isGM) game.socket.emit(SOCKET, { action: "refresh" });
  }
});
