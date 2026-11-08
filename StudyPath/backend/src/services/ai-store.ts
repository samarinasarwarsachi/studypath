import { decryptChatContent, encryptChatContent } from './chat-crypto.js';

export const MESSAGE_COLUMNS = 'id, conversation_id, role, encrypted_content, nonce, authentication_tag, encryption_version, aad_version, created_at';
export const CONVERSATION_COLUMNS =
  'id, title, encrypted_title, title_nonce, title_authentication_tag, title_encryption_version, title_aad_version, created_at, updated_at';

const UNREADABLE = '[This message could not be decrypted]';

/** Decrypts one message row; null (never an exception) when it cannot be authenticated. */
export function tryDecryptMessage(row: any): string | null {
  try {
    return decryptChatContent(row, undefined, undefined, { kind: 'message', conversationId: row.conversation_id, messageId: row.id, role: row.role });
  } catch {
    console.error(`[ai] message ${row.id} failed authentication (key missing, row moved, or data altered)`); // ids only
    return null;
  }
}

export const toApiMessage = (row: any) => ({
  id: row.id, role: row.role, sender: row.role === 'user' ? 'USER' : 'AI',
  content: tryDecryptMessage(row) ?? UNREADABLE, created_at: row.created_at,
});

export function encryptTitle(conversationId: number, title: string) {
  const e = encryptChatContent(title, undefined, undefined, { kind: 'title', conversationId });
  return [e.encrypted_content, e.nonce, e.authentication_tag, e.encryption_version, e.aad_version];
}

export function readTitle(row: any): string {
  if (row.encrypted_title) {
    try {
      return decryptChatContent(
        { encrypted_content: row.encrypted_title, nonce: row.title_nonce, authentication_tag: row.title_authentication_tag,
          encryption_version: row.title_encryption_version, aad_version: row.title_aad_version },
        undefined, undefined, { kind: 'title', conversationId: row.id });
    } catch {
      console.error(`[ai] title of conversation ${row.id} failed authentication`);
      return 'Untitled chat';
    }
  }
  return row.title || 'Untitled chat'; // legacy row not yet migrated by scripts/migrate-ai-v2.ts
}

export const toApiConversation = (row: any) => ({ id: row.id, title: readTitle(row), created_at: row.created_at, updated_at: row.updated_at });