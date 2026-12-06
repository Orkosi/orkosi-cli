'use strict';

/**
 * lib/commands/products.js: orkosi products list | products get | status. Each is one read of the public API:
 *
 *   products list     GET /products
 *   products get      GET /products/<id>
 *   status            GET /products/<id>/status   (environments, their latest deployments, the tasks)
 *
 * The API takes a product by its id. A person names it by its slug or its name, so those are looked up in the
 * key's own product list first (the same rule as the Orkosi MCP server).
 */

const { CliError, usage } = require('../errors');
const { keyValues, shortDate, clean } = require('../output');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 200;
const MAX_PAGES = 10;

/** A --limit or --offset as the API takes it. @param {string|undefined} raw @param {string} flag @param {number} min */
function wholeNumber(raw, flag, min) {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!/^\d+$/.test(String(raw).trim()) || n < min) throw usage(`${flag} must be a whole number of ${min} or more.`);
  return n;
}

/**
 * The id of the product a person named by id, slug or name.
 * @param {{ request: Function }} client
 * @param {string} ref
 * @returns {Promise<string>}
 */
async function resolveProductId(client, ref) {
  const wanted = String(ref).trim();
  if (UUID_RE.test(wanted)) return wanted;
  let offset = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await client.request({ path: '/products', query: { limit: PAGE, offset } });
    const rows = res.body && Array.isArray(res.body.data) ? res.body.data : [];
    const hit =
      rows.find((p) => p.slug === wanted) ||
      rows.find((p) => String(p.name || '').toLowerCase() === wanted.toLowerCase());
    if (hit) return String(hit.id);
    const total = res.body && res.body.page ? res.body.page.total : null;
    offset += rows.length;
    if (!rows.length || total === null || total === undefined || offset >= total) break;
  }
  throw new CliError(`No product "${clean(wanted)}" in this workspace.`, {
    code: 'NOT_FOUND',
    hint: 'Run "orkosi products list" to see the products this key can reach.',
  });
}

const PRODUCT_COLUMNS = [
  { title: 'SLUG', key: 'slug' },
  { title: 'NAME', key: 'name', max: 40 },
  { title: 'STATUS', key: 'status' },
  { title: 'LIFECYCLE', key: 'lifecycle' },
  { title: 'URL', key: 'url' },
  { title: 'ID', key: 'id' },
];

const productsList = {
  name: 'products list',
  group: 'Products',
  summary: 'List the products of the workspace',
  usage: 'orkosi products list [--status <status>] [--limit <n>] [--offset <n>]',
  options: {
    status: { type: 'string', value: 'status', help: 'Only active, paused or archived products' },
    limit: { type: 'string', value: 'n', help: 'How many to list (1 to 200, default 50)' },
    offset: { type: 'string', value: 'n', help: 'How many to skip' },
  },
  examples: ['orkosi products list', 'orkosi products list --status active --json'],
  async run(ctx) {
    const query = {
      status: ctx.flags.status,
      limit: wholeNumber(ctx.flags.limit, '--limit', 1),
      offset: wholeNumber(ctx.flags.offset, '--offset', 0),
    };
    const res = await ctx.client.request({ path: '/products', query });
    ctx.out.emit(res.body, () => {
      const rows = (res.body && res.body.data) || [];
      if (!rows.length) return ctx.out.line('No products.');
      ctx.out.line(ctx.out.table(PRODUCT_COLUMNS, rows));
      const total = res.body.page && res.body.page.total;
      if (total > rows.length)
        ctx.out.note(`Showing ${rows.length} of ${total}; use --limit and --offset for the rest.`);
    });
  },
};

const productsGet = {
  name: 'products get',
  group: 'Products',
  summary: 'Show one product',
  usage: 'orkosi products get <product>',
  args: [{ name: 'product', required: true, help: 'The id, the slug or the name of the product' }],
  examples: ['orkosi products get my-app', 'orkosi products get 8036a080-05d7-49f4-b932-4a25779d355b --json'],
  async run(ctx) {
    const id = await resolveProductId(ctx.client, ctx.args[0]);
    const res = await ctx.client.request({ path: `/products/${encodeURIComponent(id)}` });
    ctx.out.emit(res.body, () => {
      const p = (res.body && res.body.data) || {};
      ctx.out.line(
        keyValues([
          ['Name', p.name],
          ['Slug', p.slug],
          ['Id', p.id],
          ['Status', p.status],
          ['Lifecycle', p.lifecycle],
          ['Provisioning', p.provisioning_status],
          ['Type', p.product_type || p.app_type],
          ['URL', p.url],
          ['Description', p.description],
          ['Created', shortDate(p.created_at)],
          ['Updated', shortDate(p.updated_at)],
        ]),
      );
    });
  },
};

const ENVIRONMENT_COLUMNS = [
  { title: 'ENVIRONMENT', key: 'env' },
  { title: 'STATUS', key: 'status' },
  { title: 'HEALTH', key: 'health' },
  { title: 'ADDRESS', key: 'hostname' },
  { title: 'LAST DEPLOY', get: (e) => (e.deployments && e.deployments[0] ? e.deployments[0].status : null) },
  { title: 'AT', get: (e) => (e.deployments && e.deployments[0] ? shortDate(e.deployments[0].created_at) : null) },
  {
    title: 'CHANGE',
    get: (e) => (e.deployments && e.deployments[0] ? e.deployments[0].commit_message : null),
    max: 50,
  },
];

const status = {
  name: 'status',
  group: 'Hosting',
  summary: 'Show where a product is deployed and how its last deploys went',
  usage: 'orkosi status <product>',
  args: [{ name: 'product', required: true, help: 'The id, the slug or the name of the product' }],
  examples: ['orkosi status my-app', 'orkosi status my-app --json'],
  async run(ctx) {
    const id = await resolveProductId(ctx.client, ctx.args[0]);
    const res = await ctx.client.request({ path: `/products/${encodeURIComponent(id)}/status` });
    ctx.out.emit(res.body, () => {
      const data = (res.body && res.body.data) || {};
      const p = data.product || {};
      const environments = Array.isArray(data.environments) ? data.environments : [];
      ctx.out.line(`${clean(p.name || p.slug || id)} (${clean(p.slug || id)}): ${clean(p.status || 'unknown')}`);
      if (p.url) ctx.out.line(clean(p.url));
      ctx.out.line('');
      if (!environments.length) ctx.out.line('Not hosted yet: no environment.');
      else ctx.out.line(ctx.out.table(ENVIRONMENT_COLUMNS, environments));
      for (const e of environments) {
        const failed = e.deployments && e.deployments[0] && e.deployments[0].error;
        if (failed) ctx.out.line(`\n${clean(e.env)} failed: ${clean(failed)}`);
        if (e.paused_reason) ctx.out.line(`\n${clean(e.env)} is paused: ${clean(e.paused_reason)}`);
      }
      if (data.tasks) {
        const byStatus = Object.entries(data.tasks.by_status || {}).map(([s, n]) => `${clean(s)} ${n}`);
        ctx.out.line(
          `\nTasks: ${data.tasks.total} in all, ${data.tasks.open} open${byStatus.length ? ` (${byStatus.join(', ')})` : ''}`,
        );
      }
    });
  },
};

module.exports = [productsList, productsGet, status];
module.exports.resolveProductId = resolveProductId;
module.exports.wholeNumber = wholeNumber;
