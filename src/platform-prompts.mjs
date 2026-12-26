import {retiredCommandLines} from '../public/retired-commands.js';
import { defaultOrganizerPrompt } from './conversation-organizer.mjs';
import {discussionInstructions} from './discussion-policy.mjs';
import { tr, isMessage, runWithLanguage } from './i18n.mjs';
import { createHash } from 'node:crypto';

/** The assistant's fixed duties, read fresh for every turn so an upgrade or a language change applies at once. */
export const assistantInstructions = () => tr('assistant.instructions');
export const defaultPlatformPrompt = () => tr('minimal.platformTemplate');

// The supervisor has its own editable coordination template; it is not a shared rule for other roles.
export const defaultSupervisorPrompt = () => tr('minimal.supervisorTemplate');

/** Runtime rules are always English; UI-localized defaults and user-saved prompts stay independent. */
export function englishExecutionRules(run,options) {
  return runWithLanguage('en',()=>executionRules(run,options));
}

/** All runtimes share this execution boundary so adapters and the approved stage cannot contradict each other. */
export function executionRules(run,{minimal=false}={}) {
  const discussion=discussionInstructions(run);
  if(discussion&&run.turnPurpose&&run.turnPurpose!=='task')return discussion;
  const purpose=run.execution?.purpose;
  // Plans refuse deploy, migration and production stages, so a minimal turn names only merge and review boundaries;
  // what a review must contain is already in the platform prompt, so only the read-only, pinned-version part is repeated.
  if(minimal)return [purpose==='merge'?tr('platformPrompts.scheduledMergeStageYouMay'):'',
    ['audit','review'].includes(purpose)?tr('turnInput.reviewStage'):''].filter(Boolean).join('\n');
  return tr('platformPrompts.handleOnlyAssignmentDoNot', { discussion, p2: tr('platformPrompts.useWbCallForRole'), p3: run.roleSnapshot?.systemSupervisor?tr('platformPrompts.workingRolesMayConsultDiscuss'):'', p4: purpose==='merge'?tr('platformPrompts.scheduledMergeStageYouMay'):tr('platformPrompts.unlessMergeStageScheduledDo'), p5: ['deploy','migration','production'].includes(purpose)?tr('platformPrompts.exclusiveStageOnlyTargetsOperations'):tr('platformPrompts.doNotReleaseOperateProduction'), p6: ''  });
}
const DEFAULT_FIELD_LIMIT = 128;
// Match only exact previous EN/ZH defaults; custom edits must survive prompt upgrades.
const LEGACY_SUPERVISOR_DEFAULTS = new Set([
  // Defaults before the supervisor stopped restating transferred results and looked only at the stuck task.
  'f45e603445b90eb261b7d0b82b0f8d00edeea162285fceb5a4744eacd17dcb62',
  '6a1038fd750312a737e28c869094567b422381e825cdc1b996f84c74853c1724',
  // Defaults before the supervisor was told how to transfer: create the task, then wb call --kind transfer --task.
  'd10ca3af465f888e22f597a777c3e438071346d02630f0aca7ead8a231d0eac5',
  '36a69ad10ccc1274b1d3d82a0437e44d0bedb91e80ba543ebe66a1b47bc3f6ba',
  // Exact defaults before task-driven collaboration.
  '9fd60d14949af20883ae03e75daf592f86e323b4be329bfb4f0d166d56f438ba',
  '542d638a7020bbad92a8a4ed48f0f78e3b3f0de565a656b7df6a024300e13be5',

  'b70469e34eb2fc33bb75bad89ee5be8fdd4e1a79a9c76980d9e3c4f255fdf799',
  '8f2563680caa7f54a98bef237606618631e486a2e149e6b393a407b8c3fafba4',
  'd9aa330ed0fb40ce9ae07c94125427c03a92da70248d7c8e952f15d93ea754b1',
  '8698bb5f135b63bd01bc77efb6a6067903875831f20c76c1f8520cf30ecb896a',
  '68986281a3826c62394241e4e51068168a575bd615a65c415009538a625a93f7',
  'b9c53a1fc442a02fdf46bb50169105a1c8c012c3a5593d1270588e7ca1e40c1f',
  'bc1b43525dbdd2642f780776d9f7974f62eb41691d80fb3671a56fb6cecc6118',
  'febb81a33a504d8393ffe0a8d053ed953f9a9b8ae8879f782db09adcfd1d9b3e',
  'be0c5fc6adbdc4bd7ace76de8489a94d2b944ee6b577e346b18730c195c3eba1',
  'f4fdcbae86b204daad8506f4f8a431c48fa73052980abafdd6cd55434f2414fe',
  // Defaults before the goal-ownership line; saved copies of them follow the new built-in template.
  '2f93053a4afdc8f4f1e9c3a9a1134cf6915e3ad1481bb61a14cf53b1abccfa01',
  '5028d377bc872bb766d72588011c48dbaa4446350c5b3ca908d4517b02e3ad69',
  // Defaults before the receipt/four-item close-out template.
  'd190ea330847f51e444ed00ff69ca8dce4581ab6e6ff7269c046dbfdf56e2284',
  'ba52194b15a44c3e211e6b9d11ff63600ad4f53b831e55685b5deb3625b1206b',
  // Defaults before not-executed receipts, acknowledged/batch verification and the single-patrol rule.
  '97cb5f80cacbe949d4174487ee050d686f803b87210fef6a679244e893926917',
  '2e1f318253219def1ff5dd028af03961a368639bd4fc9bde5b8f518be081c46a',
  // Exact defaults before the operator-aligned templates; never include customized prompt text.
  '05423256820bf20af920b4876484122f324ba86b7738d4f57d5ce6152bf6d57e',
  '3d93b7e8d344da4e1fc565d50cfe541c7073e50238c07d809f705a8014dfb034',
  // Defaults before the supervisor stopped coding and started routing unaddressed messages by peers' state and balance.
  '55ab7467b3ebfd0d14e8e142155ae64b3798b61daad78d5cec5fa34a17e15c1e',
  '8ab1ec3517d5e91083434ca363fb4a59a25153b2422af339a84d142674d9a137',
  // Defaults before the supervisor took on the simplest tasks itself.
  'fb1b0d4f6d221456decc6772b6a971ca37fb97981836b6967587bf706367b2d9',
  '5c5a736260792f1eea3239614c4cdb1528aa3bd714bacabd15840495261fe156',
  // Defaults before whole-task transfer, stall handling and the end of wb schedule / wb progress / wb setup propose.
  '658468f3a543b60041dc94da72c10d877e07e8f85687c8cde715377ca9b87725',
  '891c4412e1ff62d8ca3264e1627dc12b10678a2025b0cafaa907384b48751bb0'
]);
const LEGACY_PLATFORM_DEFAULTS = new Set([
  // Defaults before roles were asked to create a task when asking others to collaborate.
  '72db3f515e9e9b9f7ed2bcbf26ef0683008f4a6d9e3280a30645097bb3b3c6ab',
  '96802b0aa862bc80cb8a8b4e14104b66092a579df76aa7db345c8a566554d578',
  'ee2e0467fca2b86c8434affc53faa7ab5542dc2ff2a757180ec4d0438ccdd781',
  '68b63bf13a5e802f548cb41cf502402df12bfe0838c7e2cf69acf4f732ff38e3',
  // Exact defaults before task-driven collaboration.
  '13d2e34a3a5a8fd0cbe946442693a46e8601a49be87751623acad8dfe7ec3d4b',
  '5470aa8edaecde124ea8c024d4929a92ff091fe5939353b57559ac645e719cc9',

  '4a7bd0d1a4bedbfd714d1493b7fd6c9a439bfec754a23f43d150a845ff249324',
  '1b15541e57fced0e26eaf3f6b601629e3099cd8a292d8196fcbfcfa38b88d2a9',
  '45204542deb0ef8dc50cf0793405c91417f586d7b8af901158c658667a2b82fe',
  '3be86c9e60917e7f697d6a17f50efd7a36793a69ee8551b49f7df5436aad7671',
  // Long defaults before the concise template with receipts, structured calls, per-file sync status and error codes.
  '46251e959abf53517d8f8f4a8f20e036b4a9f251fbe9f590779bcfe5159b6b33',
  '59bd2efea7e7abfdbf2080ba5c50d0114800e9d4694f273bfbd141fe8baec0a1',
  // Exact defaults before the operator-aligned templates; custom and explicitly empty prompts remain unchanged.
  'b69fedfb2ef0c528a66f62b624095c0353d62948bb86879b1b98cd21c034bc69',
  '1f60ca54f13ca8da234dd30bef95ba7b19f38d8e4f4b4dd0ab38e07bf9c44f3f',
  // Defaults before the four ask-the-user cases, roles choosing whom to @, and review/sync/error text moving to wb help.
  '4b0fb508e9184a7acb0f42f8a1ad72d48c2728c54335df5895fb46a4163782bf',
  '1a1c7c92c460eb03cf2cd50d2e28f3f5d70f4bf57b6d5d4156089f1a71e70801',
  // Defaults before every @ had to be handled, reviews in turn, evidence-backed challenge and report only for assigned work.
  'ab94b6b0f24365f002461752c06a195e7f65602e7c42ba2fb5fa17901f6f5185',
  '425555463ecd6044365b7ecfec4f40ec07ad996d5587dba08191b2f2be4a5db4',
  // Defaults before the short template: no wb report, owners of transferred tasks, device > quota > idle.
  '9d72984584070cec25b18a4d085c55b2e1fba00a362c4cf4366af7a38d811a38',
  'f2a7f7f83e8454bcc2d7c1b20115c39f29448d8e7844513f397d307ffc276c27',
  // Defaults before the working-folder rules: worktrees sync, Git state is per device.
  '6148454d934c658c680e3dd039ecdf4adc18360b035b36c4458ce6f0eb0dcbd6',
  '2ba6d1155fe768f3af3697bd85df654be7d379e3df9fdc30837135d3d4c8ad86',
  // Defaults before worktrees stopped syncing: no worktrees of your own, no branch switching in the shared folder.
  '530d9f029e6063a00fe46b1fe6cd24549601a846edc4090efe1881dcdedb6c2c',
  'df7c8bc92852404aa2f1c5b0cf08d696650d4301d0f9823c13ec651f657cc413',
  // Defaults before the rule against carrying files or bulk data in the chat.
  'd4dc68ab68a56e878db63df2103ee593080818875043e3e921b3e5b64e4ddcf5',
  '2af981fb0fbafeb43a1def233f1fd7c98dac904c555ba5cb2559254703712a84',
  // Defaults before roles were told to read other devices' files themselves with wb device.
  '0600e6f1aa67dafd54c62c3bf4b48ffc11898a7ac644b589c9b62db8e63d8304',
  'fbc455ad3100ed1885946d7e6f2986d49c1a924e2e89c1a077250406216835c3',
  // Defaults before work materials left /tmp, task descriptions held only the current state, and reviews were sized to the change.
  '3fdbf1bde2150d398e0c00f5b0d43275f6b2f5f12321c7873309526a6d752205',
  'e7e2d387202ae8d70f8f0e466ba691e82034a202937f6c5ed518311ac483e8cb',
  // Defaults before wb device could write and independent reviewers could read other devices.
  '7b38305fa620f1b58819b221f78a09e766b22cdbed359e6bd0a30a8e3f19e46e',
  'd522244b3d4914fb6a1f298de9c9acd08cf6d500e6529f68a5d517230a075486',
  // Defaults before four-item assignments, step conclusions in task updates, reviews split by scope and the must-fix rule.
  '6a752da68f4413a6c3877e384f86c58f1d5bc131e75f0b1db5524201dbde8ff6',
  '7da5c4d2225ca0c004c615eb18dd4ebec09409681da48ee13a9f5179c06488af',
  // Defaults before gaps named only after checking, earlier conclusions in .workbench/docs and settled conclusions in assignments.
  '2d58d56c3db65da8e9641da0a082b1290c0993a8c400c7fffd2f5d6eb3ca46a7',
  'd015a181387f797f3b9161d7835947c7ef3f74c141e5f9858815d1ea321b1200',
  // Defaults before report names were kept off the instruction files CLIs load (CLAUDE.md, AGENTS.md, GEMINI.md).
  '840fe074a89dd2542b022a7337389f6419f90a63ab8588e9635c2da99647c330',
  '371634dcbb64e3ba26e4efa97ce713f5157c8e96238095cc5d59e370c3070be4',
  // Defaults before roles did the work themselves by default and only large changes went to another role for review.
  '342f158b0dd8fd1a5164f29a33e9cf11f23e413c2f14eb242e6ee25c15a7fd46',
  '27ee23b1eb278a7f50f4bdab63cd61b5b72746813ad2de478ca37af720b4642f',
  // Defaults before assigned roles were told to ask the user themselves instead of handing questions back to the assigner.
  '4f906515d978c321ea255a3b7ddffc0e41173ba06283bbe588e4a2c47e641569',
  'bc2d3bd4edf94c519583b14f630dfff94c26c54dbf860ae0e89fe6fb8ac204c3',
  // Defaults before roles were told when to search platform memory (wb memory search) and the group chats (wb history).
  'ff3c4b8f0e58458d73c995772436685c35e6c6e2d3676d2071526641c367b470',
  '88dc45f7e62b484aa31a070d59e245003d16bf070cf8aed37431c95a4860281c',
  // Defaults before roles were told to follow long work they handed out and correct it with wb call --kind steer|interrupt.
  'cb5089e5fc403994ceb405ef8610ee249bdd276fd75bb06ba62c0243d11b21f4',
  '34bb536ccad14af56ef07246ddb71e498b2cdd5296fcec24d0623bb3d04a9948',
  // Defaults before roles were told to run commands on another device themselves with wb device run.
  'c618938c2548b1ccb7ba1806547c551ad52dcda0d8ba3def2da6598847135f4b',
  '9719f6c9aba2d0f7fc1783047f7acfee83f09eadde68732731372b88e8059b15',
  // Defaults before roles were told to run long commands in the background with a log and give network calls a timeout.
  'a73d8fa367c420a36283a85e1e06e45c51dafe37bd49bbb9e89d9ffbb1aea9bb',
  'f000e25d7e7ce41e8bd190405701d9d28f2b7c20211db8aa528ad9829c76802d',
  // Defaults before roles were told to take back, in the same turn, calls that are no longer needed.
  '0e0951eacabb1d6aa4da9c3d3ab81c46d3f7bb173beca5fa59624e3118a9877e',
  '710d82c8e5e47c5d8f60a63e5ced83acbf7b924965cd9e8b44129cbae4ca8c8c'
]);

/** Text saved while a built-in default was shown in another language still counts as "the default" and follows the current language; customised text is kept verbatim. */
function promptOrDefault(value, key, fallback) {
  if (typeof value !== 'string') return fallback();
  const text = value.trim();
  const legacyDefault = (key === 'platformPrompts.youFixedProjectSupervisorYou' ? LEGACY_SUPERVISOR_DEFAULTS : LEGACY_PLATFORM_DEFAULTS)
    .has(createHash('sha256').update(text).digest('hex'));
  const currentKey = key === 'platformPrompts.youFixedProjectSupervisorYou' ? 'collaboration.supervisor' : 'collaboration.platform';
  const templateKey = key === 'platformPrompts.youFixedProjectSupervisorYou' ? 'minimal.supervisorTemplate' : 'minimal.platformTemplate';
  return isMessage(text, templateKey) || isMessage(text, key) || isMessage(text, currentKey) || isMessage(text,key==='platformPrompts.youFixedProjectSupervisorYou'?'minimal.supervisorDefault':'minimal.platformDefault') || (key!=='platformPrompts.youFixedProjectSupervisorYou'&&isMessage(text,'minimal.platformDefaultLegacy1')) || legacyDefault ? fallback() : value;
}

/** Add execution-only guidance; never mutate the saved custom configuration. */
export function retiredCommandGuidance(value,kind='role') {
  const text=typeof value==='string'?value:'';
  if(kind!=='role' && promptOrDefault(text,kind==='supervisor'?'platformPrompts.youFixedProjectSupervisorYou':'platformPrompts.youRunningInControlledCollaboration',()=>null)===null)return text;
  const warning=tr('platformPrompts.retiredCommandGuidance');
  return retiredCommandLines(text).length&&!text.includes(warning)?`${text}\n\n${warning}`:text;
}

/** Suppress only legacy minimal boilerplate; current editable templates and custom text must reach execution. */
export function customExecutionPrompt(value,kind='platform') {
  const text=typeof value==='string'?value:'';
  return isMessage(text.trim(),kind==='supervisor'?'minimal.supervisorDefault':'minimal.platformDefault')
    ||kind!=='supervisor'&&isMessage(text.trim(),'minimal.platformDefaultLegacy1')
    ||isMessage(text.trim(),kind==='supervisor'?'collaboration.supervisor':'collaboration.platform')?'':retiredCommandGuidance(text,kind);
}

/** Rolling upgrades keep the old wrapping contract for Workers that have not negotiated minimal instructions. */
export function legacyExecutionPrompt(value,kind='platform') {
  if(typeof value==='string'&&!value.trim())return value;
  return customExecutionPrompt(value,kind)===''?runWithLanguage('en',()=>kind==='supervisor'?defaultSupervisorPrompt():tr('collaboration.platform')):retiredCommandGuidance(value,kind);
}

export function normalizePlatformSettings(record = {}) {
  record = record && typeof record === 'object' ? record : {};
  return {
    ...record,
    id: 'main',
    platformPrompt: promptOrDefault(record.platformPrompt, 'platformPrompts.youRunningInControlledCollaboration', defaultPlatformPrompt),
    supervisorPrompt: promptOrDefault(record.supervisorPrompt, 'platformPrompts.youFixedProjectSupervisorYou', defaultSupervisorPrompt),
    defaultSupervisorRuntime: typeof record.defaultSupervisorRuntime === 'string' ? record.defaultSupervisorRuntime : '',
    defaultSupervisorModel: typeof record.defaultSupervisorModel === 'string' ? record.defaultSupervisorModel : '',
    defaultSupervisorEffort: typeof record.defaultSupervisorEffort === 'string' ? record.defaultSupervisorEffort : '',
    conversationOrganizer: record.conversationOrganizer && typeof record.conversationOrganizer==='object' ? {...record.conversationOrganizer,...(typeof record.conversationOrganizer.prompt==='string'&&isMessage(record.conversationOrganizer.prompt.trim(),'conversationOrganizer.youOnlyOrganizeConversationSpecified')?{prompt:defaultOrganizerPrompt()}:{})} :
      {nodeId:'',runtime:'',model:'',effort:'',prompt:defaultOrganizerPrompt(),revision:0},
    memoryOrganizer: record.memoryOrganizer && typeof record.memoryOrganizer==='object' ? {time:'03:00',...record.memoryOrganizer} : {nodeId:'',runtime:'',model:'',effort:'',time:'03:00',revision:0},
    promptsUpdatedAt: record.promptsUpdatedAt || null
  };
}

/** Organizer settings only affect later input versions; they do not modify the saved prompts of working roles. */
export function updateConversationOrganizer(record,input) {
  const current=normalizePlatformSettings(record);
  const fields={};
  for(const key of ['nodeId','runtime','model','effort','prompt']) {
    if(typeof input?.[key]!=='string' || input[key].length>(key==='prompt'?6000:128))throw new Error(tr('platformPrompts.invalidConversationOrganizerSetting', { key }));
    fields[key]=input[key].trim();
  }
  if(fields.nodeId && (!fields.runtime || !fields.model))throw new Error(tr('platformPrompts.selectOrganizerDeviceCliModel'));
  if(!fields.nodeId && (fields.runtime || fields.model))throw new Error(tr('platformPrompts.organizerDeviceNotSelected'));
  return {...current,conversationOrganizer:{...fields,revision:(current.conversationOrganizer?.revision||0)+1,updatedAt:new Date().toISOString()}};
}

/** The memory organizer is its own device/CLI/model, usually a cheap one; it runs once a day at a local time on Home. */
export function updateMemoryOrganizer(record,input) {
  const current=normalizePlatformSettings(record);
  const fields={};
  for(const key of ['nodeId','runtime','model','effort','time']) {
    if(typeof input?.[key]!=='string' || input[key].length>128)throw new Error(tr('platformMemory.invalidSetting', { key }));
    fields[key]=input[key].trim();
  }
  if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(fields.time))throw new Error(tr('platformMemory.invalidSetting', { key:'time' }));
  // The browser's zone, so "daily at 03:00" means the user's 03:00 even when Home runs elsewhere; Home's own zone if absent.
  if(input?.timezone!==undefined) {
    if(typeof input.timezone!=='string' || input.timezone.length>64)throw new Error(tr('platformMemory.invalidSetting', { key:'timezone' }));
    try { new Intl.DateTimeFormat('en',{timeZone:input.timezone||undefined}); } catch { throw new Error(tr('platformMemory.invalidSetting', { key:'timezone' })); }
    fields.timezone=input.timezone.trim();
  }
  if(fields.nodeId && (!fields.runtime || !fields.model))throw new Error(tr('platformMemory.selectDeviceCliModel'));
  if(!fields.nodeId && (fields.runtime || fields.model))throw new Error(tr('platformMemory.selectDeviceCliModel'));
  return {...current,memoryOrganizer:{...fields,revision:(current.memoryOrganizer?.revision||0)+1,updatedAt:new Date().toISOString()}};
}

function promptValue(value, label) {
  if (typeof value !== 'string') throw new Error(tr('platformPrompts.mustBeText', { label }));
  return value.trim();
}

function defaultValue(value, label) {
  if (typeof value !== 'string') throw new Error(tr('platformPrompts.mustBeText2', { label }));
  if (value.length > DEFAULT_FIELD_LIMIT) throw new Error(tr('platformPrompts.mustNotExceedCharacters2', { label, DEFAULT_FIELD_LIMIT }));
  return value.trim();
}

export function updatePlatformPrompts(record, input, now = new Date().toISOString()) {
  const current = normalizePlatformSettings(record);
  if(input.promptsRevision!==undefined && input.promptsRevision!==(current.promptsRevision||0))throw new Error(tr('platformPrompts.promptRevisionConflict'));
  return {
    ...current,
    promptsRevision:(current.promptsRevision||0)+1,
    platformPrompt: input.platformPrompt === undefined ? current.platformPrompt : promptValue(input.platformPrompt, tr('platformPrompts.platformPrompt')),
    supervisorPrompt: input.supervisorPrompt === undefined ? current.supervisorPrompt : promptValue(input.supervisorPrompt, tr('platformPrompts.supervisorPrompt')),
    defaultSupervisorRuntime: defaultValue(input.defaultSupervisorRuntime ?? current.defaultSupervisorRuntime, tr('platformPrompts.defaultSupervisorCli')),
    defaultSupervisorModel: defaultValue(input.defaultSupervisorModel ?? current.defaultSupervisorModel, tr('platformPrompts.defaultSupervisorModel')),
    defaultSupervisorEffort: defaultValue(input.defaultSupervisorEffort ?? current.defaultSupervisorEffort, tr('platformPrompts.defaultSupervisorReasoningEffort')),
    promptsUpdatedAt: now
  };
}

/** Platform rules come before role configuration; neither can override the permission and collaboration boundaries hard-coded in the runtime. */
/** Project notes (the project's description) go to every role of the project with its instructions, at most this many characters. */
export const PROJECT_NOTES_LIMIT = 4000;
export function projectNotesText(value) {
  const text = String(value ?? '').trim().slice(0, PROJECT_NOTES_LIMIT);
  return /[\uD800-\uDBFF]$/.test(text) ? text.slice(0, -1) : text;
}

export function composeAgentInstructions(platformPrompt, roleInstructions) {
  const platform = retiredCommandGuidance(platformPrompt,'platform').trim();
  const role = retiredCommandGuidance(roleInstructions).trim();
  if (!platform) return role;
  if (!role) return platform;
  return tr('platformPrompts.platformPromptDoesNotOverride', { platform, role });
}
