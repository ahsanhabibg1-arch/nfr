import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Stage 06 Task 6 + Task 12.9 — save outcome handling.
 *
 * The load-bearing rule — a failed save must not refresh the canvas — is proven
 * behaviourally in `stage06-builder-dom.test.ts` by calling
 * `canvasTokenAfterSave` on both branches.
 *
 * What remains here is one genuinely structural check: that the error branch
 * flashes the error and the success message is confined to the `ok` branch.
 * That cannot be driven from this runner, because the handler lives inside a
 * `startTransition` callback and there is no DOM environment. So it is a source
 * check, and it is NAMED as one.
 *
 * It sits in its own file deliberately. The Stage 03 quality gate operates per
 * file: once a file reads product source, every test in it whose title contains
 * a rendering verb is treated as a source-text claim. `stage06-builder-dom.test.ts`
 * is full of legitimate `renders …` titles that assert real rendered output, so
 * putting this assertion there made the gate flag eight innocent tests. The gate
 * was right; the fix is this separation, not an exemption.
 */

const EDITOR = fs.readFileSync(
  path.resolve(__dirname, '..', 'views/admin/AdminPageLayoutEditor.tsx'),
  'utf8',
);

describe('Stage 06 Task 6 — save outcome wiring [structural]', () => {
  it('the save handler flashes the server error on failure [structural]', () => {
    expect(EDITOR).toContain("flash(r.error || 'Error saving draft.', 'error')");
  });

  it('the success message is inside the ok branch only [structural]', () => {
    const ok = EDITOR.indexOf("flash('Draft saved.')");
    const err = EDITOR.indexOf("flash(r.error || 'Error saving draft.', 'error')");
    expect(ok, 'success flash must exist').toBeGreaterThan(-1);
    expect(err, 'error flash must exist').toBeGreaterThan(-1);
    expect(ok, 'the success flash must sit before the error branch').toBeLessThan(err);
  });

  it('the canvas refresh goes through the testable rule, not an inline increment [structural]', () => {
    // If this is ever inlined back to `setCanvasRefreshToken((n) => n + 1)`
    // inside the ok branch, the failure branch stops being covered by a test.
    expect(EDITOR).toContain('canvasTokenAfterSave(r, n)');
  });

  it('no autosave timer was introduced [structural]', () => {
    // Stage 06 forbids silent autosave unless its safety is verified. Asserting
    // the absence, because "we did not add autosave" is otherwise unfalsifiable.
    expect(EDITOR).not.toMatch(/setInterval\s*\(/);
    expect(EDITOR).not.toMatch(/setTimeout\s*\([^)]*saveDraft/);
    expect(EDITOR).not.toMatch(/\bautosave\b/i);
  });

  it('publishing still requires an explicit confirmation [structural]', () => {
    expect(EDITOR).toMatch(/publish[\s\S]{0,200}window\.confirm/i);
  });
});

/**
 * The refusal must outlive its toast, and Publish must not route around it.
 *
 * The incident: a Plan & Watch count of 10 was refused server-side, reported
 * in a six-second toast, and then Publish put the previous draft live and said
 * "Published — live on the public site." Both halves were needed to produce a
 * page that would not change while the CMS reported success, so both are
 * pinned. Structural for the same reason as the block above — the handlers run
 * inside `startTransition` and this runner has no DOM.
 */
describe('save refusal is persistent, and publish cannot bypass it [structural]', () => {
  it('a refused save sets persistent state, not only a toast [structural]', () => {
    expect(EDITOR).toContain('setSaveError(');
    // Set on the non-conflict failure path, cleared on success.
    expect(EDITOR).toMatch(/setSaveError\(r\.error \|\|/);
    expect(EDITOR).toContain('setSaveError(null)');
  });

  it('the refusal is rendered as a banner with a stable hook [structural]', () => {
    expect(EDITOR).toContain('data-nfr-save-error="1"');
    expect(EDITOR).toMatch(/\{saveError && \(/);
    // Same treatment the conflict banner gets, for the same reason.
    expect(EDITOR).toMatch(/data-nfr-save-error="1"[\s\S]{0,400}Not saved/);
  });

  it('the banner is announced, like the conflict banner [structural]', () => {
    const at = EDITOR.indexOf('data-nfr-save-error="1"');
    expect(at).toBeGreaterThan(-1);
    expect(EDITOR.slice(Math.max(0, at - 200), at)).toContain('role="alert"');
  });

  it('publish saves first when there are unsaved changes [structural]', () => {
    // `publishLayoutAction` publishes the STORED draft, so publishing while
    // dirty used to put something other than what is on screen live.
    expect(EDITOR).toMatch(/const publish = \(\) => \{\s*if \(dirty\) \{/);
    expect(EDITOR).toMatch(/if \(!\(await persistDraft\(\)\)\)/);
  });

  it('a refused save ABORTS the publish [structural]', () => {
    const guard = EDITOR.indexOf('if (!(await persistDraft()))');
    expect(guard, 'publish must consult the save result').toBeGreaterThan(-1);
    const after = EDITOR.slice(guard, guard + 300);
    expect(after, 'it must return before publishing').toContain('return;');
    expect(after.indexOf('return;'))
      .toBeLessThan(after.indexOf('publishLayoutAction'));
  });

  it('the save logic is shared, not duplicated into publish [structural]', () => {
    // One implementation of "save and interpret the result". Two would drift,
    // which is the fault this whole change exists to remove.
    expect(EDITOR.split('saveDraftAction(activeKey, slots, loadedVersion)').length - 1).toBe(1);
  });
});
