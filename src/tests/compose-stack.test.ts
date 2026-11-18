import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import test from 'node:test';

const requireFromHere = createRequire(__filename);

const {
  buildComposeCommandPlan,
  isTruthy,
  parseLegacyComposeServiceHealthStatus,
  supportsComposeWaitFlag,
} = requireFromHere('../../scripts/lib/compose-stack.cjs') as {
  readonly buildComposeCommandPlan: (input: {
    readonly commandName: 'up' | 'down' | 'logs' | 'status';
    readonly composeInvocation: {
      readonly command: string;
      readonly prefixArgs: readonly string[];
      readonly supportsProfileFlag: boolean;
      readonly supportsWaitFlag: boolean;
    };
    readonly environment: NodeJS.ProcessEnv;
  }) => {
    readonly args: readonly string[];
    readonly healthWaitServices: readonly string[];
  };
  readonly isTruthy: (value: string) => boolean;
  readonly parseLegacyComposeServiceHealthStatus: (
    psOutput: string,
    serviceName: string,
  ) => 'healthy' | 'starting' | 'unhealthy' | 'missing';
  readonly supportsComposeWaitFlag: (composeUpHelpOutput: string) => boolean;
};

void test('compose stack truthy parsing normalizes case and whitespace', () => {
  assert.equal(isTruthy('TRUE'), true);
  assert.equal(isTruthy(' True '), true);
  assert.equal(isTruthy('YES'), true);
  assert.equal(isTruthy('On'), true);
  assert.equal(isTruthy('false'), false);
  assert.equal(isTruthy('0'), false);
});

void test('compose stack fallback omits v2-only flags and waits explicitly', () => {
  assert.deepEqual(buildComposeCommandPlan({
    commandName: 'up',
    composeInvocation: {
      command: 'docker-compose',
      prefixArgs: [],
      supportsProfileFlag: false,
      supportsWaitFlag: false,
    },
    environment: {
      EXOMEM_STACK_EMBEDDINGS_CPU: 'true',
    },
  }), {
    args: ['up', '-d', 'postgres', 'embeddings-cpu'],
    healthWaitServices: ['postgres', 'embeddings-cpu'],
  });
});

void test('compose stack v2 plan keeps profile and wait flags', () => {
  assert.deepEqual(buildComposeCommandPlan({
    commandName: 'up',
    composeInvocation: {
      command: 'docker',
      prefixArgs: ['compose'],
      supportsProfileFlag: true,
      supportsWaitFlag: true,
    },
    environment: {
      EXOMEM_STACK_EMBEDDINGS_CPU: 'true',
    },
  }), {
    args: ['compose', '--profile', 'embeddings-cpu', 'up', '-d', '--wait', 'postgres', 'embeddings-cpu'],
    healthWaitServices: [],
  });
});

void test('compose stack detects wait flag support from docker compose help output', () => {
  assert.equal(supportsComposeWaitFlag([
    'Usage:  docker compose up [OPTIONS] [SERVICE...]',
    '      --wait                 Wait for services to be running|healthy. Implies detached mode.',
  ].join('\n')), true);

  assert.equal(supportsComposeWaitFlag([
    'Usage:  docker compose up [OPTIONS] [SERVICE...]',
    '      --abort-on-container-exit  Stops all containers if any container was stopped.',
  ].join('\n')), false);
});

void test('compose stack fallback parses legacy docker-compose health output', () => {
  assert.equal(parseLegacyComposeServiceHealthStatus([
    '      Name                     Command               State               Ports',
    '----------------------------------------------------------------------------------------',
    'exomem_postgres_1   docker-entrypoint.sh postgres    Up (healthy)       127.0.0.1:55432->5432/tcp',
  ].join('\n'), 'postgres'), 'healthy');

  assert.equal(parseLegacyComposeServiceHealthStatus([
    '      Name                     Command               State               Ports',
    '----------------------------------------------------------------------------------------',
    'exomem_embeddings_1 python run.py                    Up (health: starting) 127.0.0.1:8010->8000/tcp',
  ].join('\n'), 'embeddings'), 'starting');

  assert.equal(parseLegacyComposeServiceHealthStatus([
    '      Name                     Command               State               Ports',
    '----------------------------------------------------------------------------------------',
    'exomem_postgres_1   docker-entrypoint.sh postgres    Exit 1',
  ].join('\n'), 'postgres'), 'unhealthy');
});
