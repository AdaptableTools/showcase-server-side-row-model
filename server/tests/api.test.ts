import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createDatabaseContext } from '../src/db/client.js';
import { seedDatabase } from '../src/db/seed.js';
import { OlympicWinnersService } from '../src/services/olympicWinnersService.js';

describe('SQLite node server API', () => {
  let tempDir = '';
  let service: OlympicWinnersService;
  let app: ReturnType<typeof createApp>;

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'adaptable-node-server-'));
    const dbPath = path.join(tempDir, 'test.sqlite');
    const context = createDatabaseContext(dbPath);
    seedDatabase(context.sqlite, { force: true });
    service = new OlympicWinnersService(context);
    app = createApp(service);
  });

  after(async () => {
    service.dispose();
    if (tempDir) {
      await rm(tempDir, { force: true, recursive: true });
    }
  });

  it('returns permitted values for a known column', async () => {
    const response = await request(app).get('/athletes/api/permitted-values').query({ columnId: 'country' });

    assert.equal(response.status, 200);
    assert.ok(Array.isArray(response.body));
    assert.ok(response.body.some((value: { value: string }) => value.value === 'United States'));
  });

  it('supports leaf-row paging and SQL debug output', async () => {
    const response = await request(app)
      .post('/athletes/api')
      .send({
        adaptableFilters: [],
        endRow: 10,
        groupKeys: [],
        includeSQL: true,
        pivotCols: [],
        pivotMode: false,
        rowGroupCols: [],
        sortModel: [{ colId: 'gold', sort: 'desc' }],
        startRow: 0,
        valueCols: [],
      });

    assert.equal(response.status, 200);
    assert.equal(response.body.rows.length, 10);
    assert.equal(response.body.lastRow, -1);
    assert.match(response.body.sql, /SELECT/);
  });

  it('supports grouping and aggregation', async () => {
    const response = await request(app)
      .post('/athletes/api/query')
      .send({
        adaptableFilters: [],
        endRow: 10,
        groupKeys: [],
        pivotCols: [],
        pivotMode: false,
        rowGroupCols: [{ id: 'country', field: 'country' }],
        sortModel: [{ colId: 'gold', sort: 'desc' }],
        startRow: 0,
        valueCols: [{ id: 'gold', field: 'gold', aggFunc: 'sum' }],
      });

    assert.equal(response.status, 200);
    assert.ok(response.body.rows.length > 0);
    assert.equal(response.body.rows[0].country, 'United States');
    assert.ok(response.body.rows[0].gold >= response.body.rows[1].gold);
  });

  it('treats pivotMode with empty pivotCols as grouped aggregations (Pivot Sum Layout)', async () => {
    const response = await request(app)
      .post('/athletes/api/query')
      .send({
        adaptableFilters: [],
        endRow: 10,
        groupKeys: [],
        pivotCols: [],
        pivotMode: true,
        rowGroupCols: [{ id: 'country', field: 'country' }],
        sortModel: [{ colId: 'gold', sort: 'desc' }],
        startRow: 0,
        valueCols: [
          { id: 'gold', field: 'gold', aggFunc: 'sum' },
          { id: 'silver', field: 'silver', aggFunc: 'sum' },
          { id: 'bronze', field: 'bronze', aggFunc: 'sum' },
        ],
      });

    assert.equal(response.status, 200);
    assert.ok(response.body.rows.length > 0);
    assert.equal(response.body.rows[0].country, 'United States');
    assert.equal(typeof response.body.rows[0].gold, 'number');
    assert.equal(typeof response.body.rows[0].silver, 'number');
    assert.equal(typeof response.body.rows[0].bronze, 'number');
    assert.ok(response.body.rows[0].gold >= response.body.rows[1].gold);
  });

  it('supports cleaned-up compatibility for gridFilterAST aliasing', async () => {
    const response = await request(app)
      .post('/athletes/api')
      .send({
        adaptableFilters: [],
        endRow: 5,
        gridFilterAST: {
          type: 'EQ',
          args: [
            {
              type: 'COL',
              args: ['country'],
            },
            'United States',
          ],
        },
        groupKeys: [],
        pivotCols: [],
        pivotMode: false,
        rowGroupCols: [],
        sortModel: [{ colId: 'gold', sort: 'desc' }],
        startRow: 0,
        valueCols: [],
      });

    assert.equal(response.status, 200);
    assert.ok(response.body.rows.length > 0);
    assert.ok(
      response.body.rows.every((row: { country: string }) => row.country === 'United States')
    );
  });

  it('evaluates NOT_IN, NOT_CONTAINS, and IS_NOT_BLANK expressions', async () => {
    const response = await request(app)
      .post('/athletes/api')
      .send({
        adaptableFilters: [],
        endRow: 20,
        gridFilterAST: {
          type: 'AND',
          args: [
            {
              type: 'NOT_IN',
              args: [
                { type: 'COL', args: ['sport'] },
                ['Swimming', 'Athletics'],
              ],
            },
            {
              type: 'AND',
              args: [
                {
                  type: 'NOT_CONTAINS',
                  args: [{ type: 'COL', args: ['athlete'] }, 'Michael'],
                },
                {
                  type: 'IS_NOT_BLANK',
                  args: [{ type: 'COL', args: ['athlete'] }],
                },
              ],
            },
          ],
        },
        groupKeys: [],
        pivotCols: [],
        pivotMode: false,
        rowGroupCols: [],
        sortModel: [],
        startRow: 0,
        valueCols: [],
      });

    assert.equal(response.status, 200);
    assert.ok(response.body.rows.length > 0);
    assert.ok(
      response.body.rows.every(
        (row: { athlete: string; sport: string }) =>
          row.sport !== 'Swimming' &&
          row.sport !== 'Athletics' &&
          !row.athlete.includes('Michael') &&
          row.athlete.trim() !== ''
      )
    );
  });

  it('evaluates a case-sensitive REGEX expression', async () => {
    const matched = await request(app)
      .post('/athletes/api')
      .send({
        adaptableFilters: [],
        endRow: 10,
        gridFilterAST: {
          type: 'REGEX',
          args: [{ type: 'COL', args: ['athlete'] }, '^Michael'],
        },
        groupKeys: [],
        pivotCols: [],
        pivotMode: false,
        rowGroupCols: [],
        sortModel: [],
        startRow: 0,
        valueCols: [],
      });

    assert.equal(matched.status, 200);
    assert.ok(matched.body.rows.length > 0);
    assert.ok(
      matched.body.rows.every((row: { athlete: string }) => row.athlete.startsWith('Michael'))
    );

    const unmatched = await request(app)
      .post('/athletes/api')
      .send({
        adaptableFilters: [],
        endRow: 10,
        gridFilterAST: {
          type: 'REGEX',
          args: [{ type: 'COL', args: ['athlete'] }, '^michael'],
        },
        groupKeys: [],
        pivotCols: [],
        pivotMode: false,
        rowGroupCols: [],
        sortModel: [],
        startRow: 0,
        valueCols: [],
      });

    assert.equal(unmatched.status, 200);
    assert.equal(unmatched.body.rows.length, 0);
  });

  it('evaluates IS_POSITIVE and IS_NEGATIVE expressions', async () => {
    const positive = await request(app)
      .post('/athletes/api')
      .send({
        adaptableFilters: [],
        endRow: 10,
        gridFilterAST: { type: 'IS_POSITIVE', args: [{ type: 'COL', args: ['gold'] }] },
        groupKeys: [],
        pivotCols: [],
        pivotMode: false,
        rowGroupCols: [],
        sortModel: [],
        startRow: 0,
        valueCols: [],
      });

    assert.equal(positive.status, 200);
    assert.ok(positive.body.rows.length > 0);
    assert.ok(positive.body.rows.every((row: { gold: number }) => row.gold > 0));

    const negative = await request(app)
      .post('/athletes/api')
      .send({
        adaptableFilters: [],
        endRow: 10,
        gridFilterAST: { type: 'IS_NEGATIVE', args: [{ type: 'COL', args: ['gold'] }] },
        groupKeys: [],
        pivotCols: [],
        pivotMode: false,
        rowGroupCols: [],
        sortModel: [],
        startRow: 0,
        valueCols: [],
      });

    assert.equal(negative.status, 200);
    assert.equal(negative.body.rows.length, 0);

    const zero = await request(app)
      .post('/athletes/api')
      .send({
        adaptableFilters: [],
        endRow: 10,
        gridFilterAST: { type: 'IS_POSITIVE', args: [0] },
        groupKeys: [],
        pivotCols: [],
        pivotMode: false,
        rowGroupCols: [],
        sortModel: [],
        startRow: 0,
        valueCols: [],
      });

    assert.equal(zero.status, 200);
    assert.equal(zero.body.rows.length, 0);
  });

  it('evaluates SUM and SUB expressions from + and -', async () => {
    const summed = await request(app)
      .post('/athletes/api')
      .send({
        adaptableFilters: [],
        endRow: 10,
        gridFilterAST: {
          type: 'GT',
          args: [
            {
              type: 'SUM',
              args: [
                { type: 'COL', args: ['gold'] },
                { type: 'COL', args: ['silver'] },
              ],
            },
            3,
          ],
        },
        groupKeys: [],
        pivotCols: [],
        pivotMode: false,
        rowGroupCols: [],
        sortModel: [],
        startRow: 0,
        valueCols: [],
      });

    assert.equal(summed.status, 200);
    assert.ok(summed.body.rows.length > 0);
    assert.ok(
      summed.body.rows.every((row: { gold: number; silver: number }) => row.gold + row.silver > 3)
    );

    const subtracted = await request(app)
      .post('/athletes/api')
      .send({
        adaptableFilters: [],
        endRow: 10,
        gridFilterAST: {
          type: 'GT',
          args: [
            {
              type: 'SUB',
              args: [
                { type: 'COL', args: ['gold'] },
                { type: 'COL', args: ['silver'] },
              ],
            },
            1,
          ],
        },
        groupKeys: [],
        pivotCols: [],
        pivotMode: false,
        rowGroupCols: [],
        sortModel: [],
        startRow: 0,
        valueCols: [],
      });

    assert.equal(subtracted.status, 200);
    assert.ok(subtracted.body.rows.length > 0);
    assert.ok(
      subtracted.body.rows.every(
        (row: { gold: number; silver: number }) => row.gold - row.silver > 1
      )
    );
  });

  it('returns pivot data and pivot field metadata', async () => {
    const response = await request(app)
      .post('/athletes/api/query')
      .send({
        adaptableFilters: [],
        endRow: 10,
        groupKeys: [],
        includeCount: true,
        pivotCols: [{ id: 'year', field: 'year' }],
        pivotMode: true,
        rowGroupCols: [{ id: 'sport', field: 'sport' }],
        sortModel: [{ colId: 'sport', sort: 'asc' }],
        startRow: 0,
        valueCols: [{ id: 'gold', field: 'gold', aggFunc: 'sum' }],
      });

    assert.equal(response.status, 200);
    assert.ok(response.body.rows.length > 0);
    assert.equal(response.body.success, true);
    assert.ok(Array.isArray(response.body.pivotFields));

    const pf = response.body.pivotFields[0];
    assert.equal(typeof pf.field, 'string');
    assert.equal(typeof pf.pivotValues, 'object');
    assert.equal(typeof pf.valueColumn, 'string');
    assert.equal(typeof pf.aggFunc, 'string');
    assert.ok(response.body.pivotFields.some((f: any) => f.pivotValues.year === 2000));
    assert.ok(response.body.pivotFields.some((f: any) => f.valueColumn === 'gold'));

    assert.equal(typeof response.body.rows[0].sport, 'string');
    assert.equal(typeof response.body.rows[0].id, 'string');
    assert.equal(typeof response.body.count, 'number');
    assert.ok(Array.isArray(response.body.pivotResultFields));
    assert.ok(response.body.pivotResultFields.includes('2000'));
  });

  it('supports multiple value columns with a single pivot column', async () => {
    const response = await request(app)
      .post('/athletes/api/query')
      .send({
        adaptableFilters: [],
        endRow: 5,
        groupKeys: [],
        includeCount: true,
        pivotCols: [{ id: 'year', field: 'year' }],
        pivotMode: true,
        rowGroupCols: [{ id: 'country', field: 'country' }],
        sortModel: [],
        startRow: 0,
        valueCols: [
          { id: 'gold', field: 'gold', aggFunc: 'sum' },
          { id: 'silver', field: 'silver', aggFunc: 'sum' },
          { id: 'bronze', field: 'bronze', aggFunc: 'sum' },
        ],
      });

    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    assert.ok(response.body.rows.length > 0);

    assert.ok(response.body.pivotResultFields.some((f: string) => f === '2000_gold'));
    assert.ok(response.body.pivotResultFields.some((f: string) => f === '2000_silver'));
    assert.ok(response.body.pivotResultFields.some((f: string) => f === '2000_bronze'));

    assert.ok(response.body.pivotFields.some((f: any) => f.pivotValues.year === 2000));
    assert.ok(response.body.pivotFields.some((f: any) => f.valueColumn === 'gold'));
    assert.ok(response.body.pivotFields.some((f: any) => f.valueColumn === 'silver'));
    assert.ok(response.body.pivotFields.some((f: any) => f.valueColumn === 'bronze'));
    assert.equal(response.body.pivotFields[0].aggFunc, 'sum');
  });

  it('supports multiple pivot columns', async () => {
    const yearFilter = {
      dataType: 'number',
      columnFilter: {
        ColumnId: 'year',
        Predicates: [{ PredicateId: 'Values', Inputs: [2000, 2004, 2008] }],
      },
    };
    const sportFilter = {
      dataType: 'text',
      columnFilter: {
        ColumnId: 'sport',
        Predicates: [{ PredicateId: 'In', Inputs: ['Swimming', 'Athletics', 'Gymnastics'] }],
      },
    };

    const response = await request(app)
      .post('/athletes/api/query')
      .send({
        adaptableFilters: [yearFilter, sportFilter],
        endRow: 5,
        groupKeys: [],
        includeCount: true,
        pivotCols: [
          { id: 'year', field: 'year' },
          { id: 'sport', field: 'sport' },
        ],
        pivotMode: true,
        rowGroupCols: [{ id: 'country', field: 'country' }],
        sortModel: [],
        startRow: 0,
        valueCols: [{ id: 'gold', field: 'gold', aggFunc: 'sum' }],
      });

    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    assert.ok(response.body.rows.length > 0);

    assert.ok(
      response.body.pivotFields.some(
        (f: any) =>
          typeof f.pivotValues.year === 'number' && typeof f.pivotValues.sport === 'string'
      )
    );
    assert.ok(response.body.pivotFields.every((f: any) => f.valueColumn === 'gold'));

    assert.ok(
      response.body.pivotResultFields.some((f: string) => {
        const parts = f.split('_');
        return parts.length === 2 && !Number.isNaN(Number(parts[0]));
      })
    );

    const row = response.body.rows[0];
    assert.equal(typeof row.country, 'string');
    assert.equal(typeof row.id, 'string');
  });

  it('supports multiple pivot columns with multiple value columns', async () => {
    const yearFilter = {
      dataType: 'number',
      columnFilter: {
        ColumnId: 'year',
        Predicates: [{ PredicateId: 'Values', Inputs: [2000, 2008] }],
      },
    };
    const sportFilter = {
      dataType: 'text',
      columnFilter: {
        ColumnId: 'sport',
        Predicates: [{ PredicateId: 'In', Inputs: ['Swimming', 'Athletics'] }],
      },
    };

    const response = await request(app)
      .post('/athletes/api/query')
      .send({
        adaptableFilters: [yearFilter, sportFilter],
        endRow: 3,
        groupKeys: [],
        pivotCols: [
          { id: 'year', field: 'year' },
          { id: 'sport', field: 'sport' },
        ],
        pivotMode: true,
        rowGroupCols: [{ id: 'country', field: 'country' }],
        sortModel: [],
        startRow: 0,
        valueCols: [
          { id: 'gold', field: 'gold', aggFunc: 'sum' },
          { id: 'silver', field: 'silver', aggFunc: 'sum' },
        ],
      });

    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    assert.ok(response.body.rows.length > 0);

    assert.ok(
      response.body.pivotResultFields.some((f: string) => {
        const parts = f.split('_');
        return parts.length === 3 && parts[2] === 'gold';
      })
    );
    assert.ok(
      response.body.pivotResultFields.some((f: string) => {
        const parts = f.split('_');
        return parts.length === 3 && parts[2] === 'silver';
      })
    );

    assert.ok(
      response.body.pivotFields.some(
        (f: any) => 'year' in f.pivotValues && 'sport' in f.pivotValues
      )
    );
    assert.ok(response.body.pivotFields.some((f: any) => f.valueColumn === 'gold'));
    assert.ok(response.body.pivotFields.some((f: any) => f.valueColumn === 'silver'));
  });

  it('evaluates date expression functions against date_iso', async () => {
    const query = (gridFilterAST: unknown) =>
      request(app).post('/athletes/api/query').send({
        adaptableFilters: [],
        endRow: 5,
        gridFilterAST,
        groupKeys: [],
        pivotCols: [],
        pivotMode: false,
        rowGroupCols: [],
        sortModel: [],
        startRow: 0,
        valueCols: [],
      });

    const dateColumn = { type: 'COL', args: ['date'] };

    const sameDay = await query({
      type: 'IS_SAME_DAY',
      args: [dateColumn, { type: 'DATE', args: [2008, 8, 24] }],
    });
    assert.equal(sameDay.status, 200);
    assert.ok(sameDay.body.rows.length > 0);
    assert.ok(sameDay.body.rows.every((row: { date_iso: string }) => row.date_iso === '2008-08-24'));

    const differentDay = await query({
      type: 'IS_DIFFERENT_DAY',
      args: [dateColumn, { type: 'DATE', args: ['2008-08-24'] }],
    });
    assert.equal(differentDay.status, 200);
    assert.ok(differentDay.body.rows.length > 0);
    assert.ok(
      differentDay.body.rows.every((row: { date_iso: string }) => row.date_iso !== '2008-08-24')
    );

    const past = await query({ type: 'IS_BEFORE_TODAY', args: [dateColumn] });
    assert.equal(past.status, 200);
    assert.ok(past.body.rows.length > 0);

    for (const type of ['IS_TODAY', 'IS_YESTERDAY', 'IS_TOMORROW', 'IS_AFTER_TODAY', 'IS_FUTURE', 'IS_HOLIDAY', 'IS_WORKDAY', 'IS_NEXT_WORKDAY', 'IS_PREV_WORKDAY', 'IS_THIS_WEEK', 'IS_THIS_MONTH', 'IS_THIS_QUARTER', 'IS_THIS_YEAR']) {
      const response = await query({ type, args: [dateColumn] });
      assert.equal(response.status, 200, type);
      assert.equal(response.body.rows.length, 0, type);
    }

    const isPast = await query({ type: 'IS_PAST', args: [dateColumn] });
    assert.equal(isPast.status, 200);
    assert.ok(isPast.body.rows.length > 0);
  });
});
