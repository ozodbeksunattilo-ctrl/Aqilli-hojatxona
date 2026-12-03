import { describe, expect, it } from 'vitest';
import { route, VIEW_KEYS, type BotSnapshot, type TgUpdate } from '../../shared/bot';

const snap: BotSnapshot = {
  v: 1,
  at: new Date().toISOString(),
  admins: [111111],
  header: '',
  timezone: 'Asia/Tashkent',
  texts: Object.fromEntries(VIEW_KEYS.map((k) => [k, k])) as BotSnapshot['texts'],
  employeeTexts: {},
  employees: [],
  activeShift: null,
};

const msg = (from: number, text: string): TgUpdate => ({ update_id: 1, message: { message_id: 1, chat: { id: from }, from: { id: from }, text } });

describe('/admin', () => {
  it('lets an admin add another admin by ID', () => {
    const actions = route(msg(111111, '/admin 222222'), snap);
    expect(actions).toContainEqual({ type: 'add_admin', userId: 222222, by: 111111 });
  });

  it('lists admins without an argument and rejects bad IDs', () => {
    expect(route(msg(111111, '/admin'), snap).some((a) => a.type === 'add_admin')).toBe(false);
    expect(route(msg(111111, '/admin abc'), snap).some((a) => a.type === 'add_admin')).toBe(false);
    expect(route(msg(111111, '/admin 111111'), snap).some((a) => a.type === 'add_admin')).toBe(false);
  });

  it('is refused for non-admins', () => {
    expect(route(msg(333333, '/admin 333333'), snap).some((a) => a.type === 'add_admin')).toBe(false);
  });
});
