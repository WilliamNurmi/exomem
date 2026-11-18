import { strict as assert } from 'node:assert';
import test from 'node:test';

import { compileExomemFilterSql } from '../query/filter-compiler';
import {
  isDateOnlyString,
  localDateEndUtc,
  localDateStartUtc,
  resolveHomeTimezone,
} from '../query/local-date';

const HELSINKI = 'Europe/Helsinki';

void test('isDateOnlyString accepts YYYY-MM-DD and rejects datetimes', () => {
  assert.equal(isDateOnlyString('2026-05-27'), true);
  assert.equal(isDateOnlyString('2026-05-27T00:00:00Z'), false);
  assert.equal(isDateOnlyString('2026-5-27'), false);
  assert.equal(isDateOnlyString(''), false);
});

void test('Helsinki winter date maps to EET (+02) day bounds', () => {
  assert.equal(
    localDateStartUtc('2026-01-15', HELSINKI).toISOString(),
    '2026-01-14T22:00:00.000Z',
  );
  assert.equal(
    localDateEndUtc('2026-01-15', HELSINKI).toISOString(),
    '2026-01-15T21:59:59.999Z',
  );
});

void test('Helsinki summer date maps to EEST (+03) day bounds', () => {
  assert.equal(
    localDateStartUtc('2026-06-26', HELSINKI).toISOString(),
    '2026-06-25T21:00:00.000Z',
  );
  assert.equal(
    localDateEndUtc('2026-06-26', HELSINKI).toISOString(),
    '2026-06-26T20:59:59.999Z',
  );
});

void test('spring-forward day (2026-03-29) starts in EET and ends in EEST', () => {
  const start = localDateStartUtc('2026-03-29', HELSINKI);
  const end = localDateEndUtc('2026-03-29', HELSINKI);

  assert.equal(start.toISOString(), '2026-03-28T22:00:00.000Z');
  assert.equal(end.toISOString(), '2026-03-29T20:59:59.999Z');
  // 23-hour local day: clocks jump 03:00 -> 04:00.
  assert.equal(end.valueOf() - start.valueOf() + 1, 23 * 3_600_000);
});

void test('fall-back day (2026-10-25) starts in EEST and ends in EET', () => {
  const start = localDateStartUtc('2026-10-25', HELSINKI);
  const end = localDateEndUtc('2026-10-25', HELSINKI);

  assert.equal(start.toISOString(), '2026-10-24T21:00:00.000Z');
  assert.equal(end.toISOString(), '2026-10-25T21:59:59.999Z');
  // 25-hour local day: clocks fall 04:00 -> 03:00.
  assert.equal(end.valueOf() - start.valueOf() + 1, 25 * 3_600_000);
});

void test('UTC zone date bounds are plain UTC midnights', () => {
  assert.equal(
    localDateStartUtc('2026-05-27', 'UTC').toISOString(),
    '2026-05-27T00:00:00.000Z',
  );
  assert.equal(
    localDateEndUtc('2026-05-27', 'UTC').toISOString(),
    '2026-05-27T23:59:59.999Z',
  );
});

void test('invalid calendar dates and non-dates are rejected', () => {
  assert.throws(() => localDateStartUtc('2026-02-30', HELSINKI), /not a valid calendar date/u);
  assert.throws(() => localDateStartUtc('yesterday', HELSINKI), /date-only/u);
});

void test('resolveHomeTimezone defaults to Europe/Helsinki and honors the env override', () => {
  const previous = process.env.EXOMEM_HOME_TIMEZONE;

  try {
    delete process.env.EXOMEM_HOME_TIMEZONE;
    assert.equal(resolveHomeTimezone(), 'Europe/Helsinki');
    process.env.EXOMEM_HOME_TIMEZONE = 'America/New_York';
    assert.equal(resolveHomeTimezone(), 'America/New_York');
  } finally {
    if (previous === undefined) {
      delete process.env.EXOMEM_HOME_TIMEZONE;
    } else {
      process.env.EXOMEM_HOME_TIMEZONE = previous;
    }
  }
});

void test('filter compiler converts date-only occurredAt bounds to home-timezone day intervals', () => {
  const previous = process.env.EXOMEM_HOME_TIMEZONE;

  try {
    delete process.env.EXOMEM_HOME_TIMEZONE;
    const compiled = compileExomemFilterSql({
      filter: {
        occurredAt: {
          gte: '2026-06-26',
          lte: '2026-06-26',
        },
      },
      aliases: {
        recordAlias: 'r',
        versionAlias: 'rv',
        sourceAlias: 's',
        collectionAlias: 'c',
      },
    });
    const dateParams = compiled.params.filter(
      (param): param is Date => param instanceof Date,
    );

    assert.equal(dateParams.length, 2);
    assert.equal(dateParams[0].toISOString(), '2026-06-25T21:00:00.000Z');
    assert.equal(dateParams[1].toISOString(), '2026-06-26T20:59:59.999Z');
  } finally {
    if (previous === undefined) {
      delete process.env.EXOMEM_HOME_TIMEZONE;
    } else {
      process.env.EXOMEM_HOME_TIMEZONE = previous;
    }
  }
});

void test('datetime bounds still parse unchanged', () => {
  const compiled = compileExomemFilterSql({
    filter: {
      occurredAt: {
        gte: '2026-06-01T12:30:00Z',
      },
    },
    aliases: {
      recordAlias: 'r',
      versionAlias: 'rv',
      sourceAlias: 's',
      collectionAlias: 'c',
    },
  });
  const dateParams = compiled.params.filter(
    (param): param is Date => param instanceof Date,
  );

  assert.equal(dateParams.length, 1);
  assert.equal(dateParams[0].toISOString(), '2026-06-01T12:30:00.000Z');
});
