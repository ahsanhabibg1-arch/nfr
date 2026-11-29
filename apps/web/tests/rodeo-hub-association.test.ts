import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { RoleKey } from '../lib/auth/rbac';
import type { Actor } from '../lib/cms/guard';
import type * as RodeoSvc from '../lib/cms/rodeoService';

/**
 * Hub ↔ recurring-event association, written from the admin.
 *
 * THE GAP THIS CLOSES. `RodeoHubEvent` is what prints "Part of: <hub>" on a
 * public event page, and it is read in several places — dependency counts, the
 * merge tool, the public query. Nothing anywhere could CREATE a row. Every
 * association the live site showed had come from a seed, and an editor adding
 * a recurring event had no way to put it in a hub at all.
 *
 * These run against the real database because the whole feature is a join
 * table: a mocked Prisma would assert the calls this code makes rather than
 * the rows that end up in it, which is exactly the thing that was wrong.
 */

let available = false;
let prisma: PrismaClient;
let rodeo: typeof RodeoSvc;

if (process.env.DATABASE_URL) {
  try {
    const dbmod = await import('../lib/db');
    prisma = dbmod.prisma as PrismaClient;
    await prisma.$queryRaw`SELECT 1`;
    rodeo = await import('../lib/cms/rodeoService');
    const roleSync = await import('../lib/auth/roleSync');
    await roleSync.syncRolesAndPermissions(prisma);
    available = true;
  } catch {
    available = false;
  }
}

const tag = `rha${Date.now().toString(36)}`;
const rid = () => Math.random().toString(36).slice(2, 8);

describe.runIf(available)('Hub ↔ recurring-event association', () => {
  let editor: Actor;
  const userIds: string[] = [];
  const eventIds: string[] = [];
  const hubIds: string[] = [];

  const hubsOf = async (eventId: string): Promise<string[]> => {
    const rows = await prisma.rodeoHubEvent.findMany({ where: { eventId }, select: { hubId: true } });
    return rows.map((r) => r.hubId).sort();
  };

  async function newHub(): Promise<string> {
    const { id } = await rodeo.createHub(editor, { title: `Hub ${tag} ${rid()}` });
    hubIds.push(id);
    return id;
  }

  beforeAll(async () => {
    const role = await prisma.role.findUniqueOrThrow({ where: { key: 'editor' satisfies RoleKey } });
    const u = await prisma.user.create({
      data: { email: `${tag}-editor-${rid()}@example.com`, name: `RHA editor`, status: 'ACTIVE' },
    });
    await prisma.userRole.create({ data: { userId: u.id, roleId: role.id } });
    userIds.push(u.id);
    editor = { id: u.id, roles: ['editor'] };
  });

  afterAll(async () => {
    if (!available) return;
    await prisma.rodeoHubEvent.deleteMany({ where: { OR: [{ eventId: { in: eventIds } }, { hubId: { in: hubIds } }] } });
    await prisma.rodeoEvent.deleteMany({ where: { id: { in: eventIds } } });
    await prisma.rodeoHub.deleteMany({ where: { id: { in: hubIds } } });
    await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  it('creates the association when an event is created in a hub', async () => {
    const hub = await newHub();
    const { id } = await rodeo.createEvent(editor, { name: `Event ${tag} ${rid()}`, hubIds: [hub] });
    eventIds.push(id);
    expect(await hubsOf(id)).toEqual([hub]);
  });

  it('puts one event in several hubs, because "Part of:" prints a list', async () => {
    const [a, b] = [await newHub(), await newHub()];
    const { id } = await rodeo.createEvent(editor, { name: `Event ${tag} ${rid()}`, hubIds: [a, b] });
    eventIds.push(id);
    expect(await hubsOf(id)).toEqual([a, b].sort());
  });

  it('replaces the whole set on update — added and removed in one save', async () => {
    const [a, b, c] = [await newHub(), await newHub(), await newHub()];
    const { id } = await rodeo.createEvent(editor, { name: `Event ${tag} ${rid()}`, hubIds: [a, b] });
    eventIds.push(id);

    await rodeo.updateEvent(editor, id, { name: `Event ${tag} renamed`, hubIds: [b, c] });
    expect(await hubsOf(id)).toEqual([b, c].sort());
  });

  it('clears every association when an empty list is saved', async () => {
    const hub = await newHub();
    const { id } = await rodeo.createEvent(editor, { name: `Event ${tag} ${rid()}`, hubIds: [hub] });
    eventIds.push(id);

    await rodeo.updateEvent(editor, id, { name: `Event ${tag} cleared`, hubIds: [] });
    expect(await hubsOf(id)).toEqual([]);
  });

  it('LEAVES the associations alone when hubIds is omitted', async () => {
    /*
      The distinction the optional field exists for. Every caller that predates
      this field — and the edition and venue forms, which post an event payload
      without one — must not silently wipe an event out of its hubs.
    */
    const hub = await newHub();
    const { id } = await rodeo.createEvent(editor, { name: `Event ${tag} ${rid()}`, hubIds: [hub] });
    eventIds.push(id);

    await rodeo.updateEvent(editor, id, { name: `Event ${tag} untouched` });
    expect(await hubsOf(id)).toEqual([hub]);
  });

  it('is idempotent — re-saving the same set changes nothing', async () => {
    const [a, b] = [await newHub(), await newHub()];
    const { id } = await rodeo.createEvent(editor, { name: `Event ${tag} ${rid()}`, hubIds: [a, b] });
    eventIds.push(id);

    await rodeo.updateEvent(editor, id, { name: `Event ${tag} again`, hubIds: [b, a] }); // order flipped
    expect(await hubsOf(id)).toEqual([a, b].sort());
  });

  it('ignores a duplicate id rather than failing on the composite key', async () => {
    const hub = await newHub();
    const { id } = await rodeo.createEvent(editor, { name: `Event ${tag} ${rid()}`, hubIds: [hub, hub] });
    eventIds.push(id);
    expect(await hubsOf(id)).toEqual([hub]);
  });

  it('names an unknown hub instead of surfacing a foreign-key error', async () => {
    const { id } = await rodeo.createEvent(editor, { name: `Event ${tag} ${rid()}` });
    eventIds.push(id);

    await expect(
      rodeo.updateEvent(editor, id, { name: `Event ${tag} bad hub`, hubIds: ['hub-that-does-not-exist'] }),
    ).rejects.toThrow(/hub-that-does-not-exist/);

    // And the event keeps whatever it had — a rejected save writes nothing.
    expect(await hubsOf(id)).toEqual([]);
  });

  it('reports the associations back through listEvents, so the form can prefill', async () => {
    const hub = await newHub();
    const { id } = await rodeo.createEvent(editor, { name: `Event ${tag} ${rid()}`, hubIds: [hub] });
    eventIds.push(id);

    const row = (await rodeo.listEvents()).find((e) => e.id === id);
    expect(row, 'the event must appear in the admin listing').toBeDefined();
    expect(row!.hubIds).toEqual([hub]);
  });

  it('surfaces on the public event page as the "Part of" hubs', async () => {
    const hub = await newHub();
    const { id } = await rodeo.createEvent(editor, { name: `Event ${tag} ${rid()}`, hubIds: [hub] });
    eventIds.push(id);

    const [event, hubRow] = await Promise.all([
      prisma.rodeoEvent.findUniqueOrThrow({ where: { id }, select: { slug: true } }),
      prisma.rodeoHub.findUniqueOrThrow({ where: { id: hub }, select: { slug: true, title: true } }),
    ]);

    const { getPublicEventBySlug } = await import('../lib/rodeoContent');
    const pub = await getPublicEventBySlug(event.slug);
    expect(pub, 'the event must be publicly readable').not.toBeNull();
    expect(pub!.hubs).toEqual([{ slug: hubRow.slug, title: hubRow.title }]);
  });
});
