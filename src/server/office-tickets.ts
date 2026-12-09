import crypto from "node:crypto";

// Short-lived, file-scoped capabilities; never persisted in task notes or logs.
export class OfficeTickets {
  private entries = new Map<string, { id: string; csrfToken: string; expires: number }>();
  issue(id: string, csrfToken: string, now = Date.now()): string {
    for (const [key, value] of this.entries) if (value.expires <= now) this.entries.delete(key);
    if (this.entries.size >= 256) this.entries.delete(this.entries.keys().next().value!);
    const token = crypto.randomBytes(32).toString("base64url");
    this.entries.set(token, { id, csrfToken, expires: now + 5 * 60_000 });
    return token;
  }
  read(token: string, id: string, now = Date.now()): string | null {
    const entry = this.entries.get(token);
    return entry && entry.id === id && entry.expires > now ? entry.csrfToken : null;
  }
}
