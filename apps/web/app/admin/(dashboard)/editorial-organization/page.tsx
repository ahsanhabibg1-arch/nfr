import { requireUser } from '@/lib/auth/currentUser';
import { roleHasPermission } from '@/lib/auth/rbac';
import { listCategories, listTags, listAuthors, listSubcategories } from '@/lib/cms/taxonomyService';
import { listArticleTypes, listArticleTypeAudit } from '@/lib/cms/articleTypeService';
import { getArticleTypeRegistryHealth } from '@/lib/cms/articleTypeRegistry';
import { AdminEditorialOrgPage } from '@/views/admin/AdminEditorialOrgPage';
import { prisma } from '@/lib/db';
import type { AuthorSeoValues } from '@/views/admin/AuthorWorkspace';

export default async function Page() {
  const user = await requireUser();
  // Batch 04-B: `lifecycle: 'all'` so the tab can offer a "show archived" toggle
  // without a second round trip. Batch 04-E does the same for Article Types.
  const [categories, tags, authors, subcategories, articleTypes, articleTypeAudit, health] = await Promise.all([
    listCategories(), listTags(), listAuthors(), listSubcategories({ lifecycle: 'all' }),
    listArticleTypes({ lifecycle: 'all' }), listArticleTypeAudit(20), getArticleTypeRegistryHealth(),
  ]);

  /*
    AUTH-01F — every author's shared EntitySeo row, in ONE query.

    Read here rather than inside the workspace because the workspace is a client
    component and this is the page that already fans out the rest of the tab's
    data. One `findMany` over `entityType: 'AUTHOR'` rather than a request per
    author: the SEO group must open with the stored values, since a blank field
    that is then saved is a field that erases what was there.
  */
  const seoRows = await prisma.entitySeo.findMany({
    where: { entityType: 'AUTHOR' },
    select: {
      entityId: true, seoTitle: true, metaDescription: true, canonicalOverride: true,
      ogImage: true, ogTitle: true, ogDescription: true, noindex: true,
      // SEO-INT-02 — the unified preferences, so the workspace's control shows
      // the stored decision rather than re-deriving it from the mirror.
      indexPolicy: true, followPolicy: true,
    },
  });
  const authorSeo: Record<string, AuthorSeoValues> = {};
  for (const r of seoRows) {
    const { entityId, ...values } = r;
    authorSeo[entityId] = values;
  }
  return (
    <AdminEditorialOrgPage
      categories={categories}
      tags={tags}
      authors={authors}
      authorSeo={authorSeo}
      subcategories={subcategories}
      articleTypes={articleTypes}
      articleTypeAudit={articleTypeAudit}
      /**
       * Batch 04-E — `source` tells the tab whether the application is running
       * on managed definitions or still on the compiled-in fallback, so an
       * uninitialised registry reads as "not initialised" instead of "none".
       */
      articleTypeSource={health.source}
      /**
       * Unresolved compatibility definitions for an initialised registry.
       */
      articleTypeMissing={health.missing}
      canTaxonomy={roleHasPermission(user.roles, 'taxonomy.manage')}
      canAuthors={roleHasPermission(user.roles, 'author.manage')}
      /**
       * Three separate capabilities, matching the three server-side gates. These
       * only decide what is RENDERED — every action re-checks on the server, so
       * hiding a control is never the security boundary.
       *
       * Batch 04-E.1: the evergreen flag is `articletype.seo`, which only SEO
       * Manager and Super Admin hold. An Administrator sees the value and keeps
       * full Article Type management, but cannot toggle it.
       */
      canArticleTypes={roleHasPermission(user.roles, 'articletype.manage')}
      canArticleTypeSeo={roleHasPermission(user.roles, 'articletype.seo')}
      canArticleTypeSchema={roleHasPermission(user.roles, 'system.config')}
    />
  );
}
