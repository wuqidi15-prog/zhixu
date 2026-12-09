import { describe, expect, it } from "vitest";
import { OfficeTickets } from "../src/server/office-tickets";

describe('Office attachment tickets', () => {
  it('is scoped to a file and expires after five minutes', () => {
    const tickets = new OfficeTickets();
    const token = tickets.issue('file-a', 'session-a', 1000);
    expect(tickets.read(token, 'file-a', 1001)).toBe('session-a');
    expect(tickets.read(token, 'file-b', 1001)).toBeNull();
    expect(tickets.read('forged', 'file-a', 1001)).toBeNull();
    expect(tickets.read(token, 'file-a', 301000)).toBeNull();
  });
  it('keeps tickets unpredictable, allows HEAD/GET retries, and bounds storage', () => {
    const tickets = new OfficeTickets();
    const first = tickets.issue('a', 's', 0);
    expect(first).toMatch(/^[\w-]{43}$/);
    expect(tickets.read(first, 'a', 1)).toBe('s');
    expect(tickets.read(first, 'a', 2)).toBe('s');
    for (let i = 0; i < 256; i++) expect(tickets.issue('a', 's', 10)).not.toBe(first);
    expect(tickets.read(first, 'a', 11)).toBeNull();
  });
});
