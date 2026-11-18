import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  resolveDisposableDatabasePrivilegeAction,
  resolveSmokeVectorExtensionBootstrapAction,
  SMOKE_SCRIPT_SEQUENCE,
} from '../scripts/project-smoke';

void test('project smoke applies migrations before running fixture smoke tests', () => {
  assert.deepEqual(SMOKE_SCRIPT_SEQUENCE, [
    'db:migrate:deploy',
    'query:fixture:smoke',
  ]);
});

void test('project smoke repairs missing disposable-db privileges only for host-dev', () => {
  assert.equal(resolveDisposableDatabasePrivilegeAction({
    setupMode: 'host-dev',
    canCreateDatabase: false,
  }), 'repair-host-dev-role');

  assert.equal(resolveDisposableDatabasePrivilegeAction({
    setupMode: 'compose-local',
    canCreateDatabase: false,
  }), 'reject-compose-local');

  assert.equal(resolveDisposableDatabasePrivilegeAction({
    setupMode: 'host-dev',
    canCreateDatabase: true,
  }), 'ready');
});

void test('project smoke uses compose-local superuser URLs to enable vector in disposable databases', () => {
  assert.deepEqual(resolveSmokeVectorExtensionBootstrapAction({
    setupMode: 'compose-local',
    smokePrimaryDatabaseUrl: 'postgresql://exomem@127.0.0.1:55432/exomem_smoke_primary',
    smokeShadowDatabaseUrl: 'postgresql://exomem@127.0.0.1:55432/exomem_smoke_shadow',
    composeLocalSuperuserDatabaseUrl: 'postgresql://postgres:postgres@127.0.0.1:55432/postgres',
  }), {
    type: 'compose-local-superuser',
    databaseUrls: [
      'postgresql://postgres:postgres@127.0.0.1:55432/exomem_smoke_primary',
      'postgresql://postgres:postgres@127.0.0.1:55432/exomem_smoke_shadow',
    ],
  });
});

void test('project smoke reuses setup-db.sh for host-dev vector bootstrapping', () => {
  assert.deepEqual(resolveSmokeVectorExtensionBootstrapAction({
    setupMode: 'host-dev',
    smokePrimaryDatabaseUrl: 'postgresql://exomem@localhost:5432/exomem_smoke_primary',
    smokeShadowDatabaseUrl: 'postgresql://exomem@localhost:5432/exomem_smoke_shadow',
    composeLocalSuperuserDatabaseUrl: undefined,
  }), {
    type: 'host-dev-setup-db',
    envOverrides: {
      DATABASE_URL: 'postgresql://exomem@localhost:5432/exomem_smoke_primary',
      SHADOW_DATABASE_URL: 'postgresql://exomem@localhost:5432/exomem_smoke_shadow',
    },
  });
});
