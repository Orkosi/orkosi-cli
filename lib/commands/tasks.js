'use strict';

/**
 * lib/commands/tasks.js: orkosi tasks list | tasks create | credits.
 *
 *   tasks list     GET  /tasks?product_id=<id or slug>
 *   tasks create   POST /tasks { title, product_id, description? }
 *   credits        GET  /credits
 */

const { keyValues, shortDate, clean } = require('../output');
const { wholeNumber } = require('./products');

const TASK_COLUMNS = [
  { title: 'ID', key: 'id' },
  { title: 'STATUS', key: 'status' },
  { title: 'PRODUCT', key: 'product_slug' },
  { title: 'STEP', key: 'current_step', max: 30 },
  { title: 'CREATED', get: (t) => shortDate(t.created_at) },
  { title: 'TITLE', key: 'title', max: 70 },
];

const tasksList = {
  name: 'tasks list',
  group: 'Tasks',
  summary: 'List the tasks of a product, newest first',
  usage: 'orkosi tasks list [<product>] [--status <status>] [--limit <n>] [--offset <n>]',
  args: [{ name: 'product', required: false, help: 'The id or the slug of the product; every product when left out' }],
  options: {
    status: { type: 'string', value: 'status', help: 'Only tasks in this status (in_progress, done, failed ...)' },
    limit: { type: 'string', value: 'n', help: 'How many to list (1 to 200, default 50)' },
    offset: { type: 'string', value: 'n', help: 'How many to skip' },
  },
  examples: ['orkosi tasks list my-app', 'orkosi tasks list my-app --status in_progress --json'],
  async run(ctx) {
    const query = {
      product_id: ctx.args[0],
      status: ctx.flags.status,
      limit: wholeNumber(ctx.flags.limit, '--limit', 1),
      offset: wholeNumber(ctx.flags.offset, '--offset', 0),
    };
    const res = await ctx.client.request({ path: '/tasks', query });
    ctx.out.emit(res.body, () => {
      const rows = (res.body && res.body.data) || [];
      if (!rows.length) return ctx.out.line('No tasks.');
      ctx.out.line(ctx.out.table(TASK_COLUMNS, rows));
      const total = res.body.page && res.body.page.total;
      if (total > rows.length)
        ctx.out.note(`Showing ${rows.length} of ${total}; use --limit and --offset for the rest.`);
    });
  },
};

const tasksCreate = {
  name: 'tasks create',
  group: 'Tasks',
  summary: 'Ask for a piece of work on a product',
  usage: 'orkosi tasks create <product> "<text>" [--description "<more>"]',
  description: 'The task starts as it does from the app: it may hold credits, and the same task twice is refused.',
  args: [
    { name: 'product', required: true, help: 'The id or the slug of the product' },
    { name: 'text', required: true, help: 'What should be done, in one sentence (the title of the task)' },
  ],
  options: { description: { type: 'string', value: 'text', help: 'The details, when one sentence is not enough' } },
  examples: [
    'orkosi tasks create my-app "Add a pricing page with three plans"',
    'orkosi tasks create my-app "Fix the signup form" --description "The email field accepts an empty value." --json',
  ],
  async run(ctx) {
    const body = { title: ctx.args[1], product_id: ctx.args[0] };
    if (ctx.flags.description) body.description = ctx.flags.description;
    const res = await ctx.client.request({ method: 'POST', path: '/tasks', body });
    ctx.out.emit(res.body, () => {
      const t = (res.body && res.body.data) || {};
      ctx.out.line(`Created task ${clean(t.id)}: ${clean(t.title || body.title)} (${clean(t.status || 'queued')})`);
    });
  },
};

const credits = {
  name: 'credits',
  group: 'Account',
  summary: 'Show the credit balance of the workspace',
  usage: 'orkosi credits',
  examples: ['orkosi credits', 'orkosi credits --json'],
  async run(ctx) {
    const res = await ctx.client.request({ path: '/credits' });
    ctx.out.emit(res.body, () => {
      const c = (res.body && res.body.data) || {};
      ctx.out.line(
        keyValues([
          ['Balance', c.balance],
          ['Reserved', c.reserved],
          ['Available', c.available],
        ]),
      );
    });
  },
};

module.exports = [tasksList, tasksCreate, credits];
