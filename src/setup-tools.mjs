import { agentRequest } from './agent-bridge.mjs';
import { readFile } from 'node:fs/promises';
import { tr } from './i18n.mjs';

/** What only the user's assistant may ask for; Home checks the run again. */
async function request(pathname, input = {}) {
  if (!process.env.WB_HOME || !process.env.WB_RUN_ID) throw new Error(tr('assistant.only'));
  return agentRequest(pathname, { ...input, runId: process.env.WB_RUN_ID });
}
export const setupCatalog = name => request('/api/agent/setup/catalog', name ? { name } : {});
/** wb call --item: carries the user's words to the chat, session or question the item belongs to. */
export const relayWords = async ({ item, text, file }) => request('/api/agent/platform-relay', { item: item.replace(/^#/, ''), text: file === undefined ? text : await readFile(file, 'utf8') });
/** wb history for the assistant: every project's chats and every registered session. */
export const platformHistory = input => request('/api/agent/platform-history', input);
