import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { validateHealthCheck, executeHealthCheck, migrateRecipeHealthChecks } from '../src/core/recipe-health-dsl';

describe('Recipe Health Check DSL', () => {
  it('should validate env_exists checks', () => {
    const result = validateHealthCheck({ type: 'env_exists', name: 'NODE_ENV' });
    expect(result.valid).toBe(true);

    const invalid = validateHealthCheck({ type: 'env_exists' });
    expect(invalid.valid).toBe(false);
    expect(invalid.error).toContain('name');
  });

  it('should validate env_equals checks', () => {
    const result = validateHealthCheck({ type: 'env_equals', name: 'NODE_ENV', value: 'production' });
    expect(result.valid).toBe(true);

    const noValue = validateHealthCheck({ type: 'env_equals', name: 'NODE_ENV' });
    expect(noValue.valid).toBe(false);
  });

  it('should validate url_responds checks', () => {
    const result = validateHealthCheck({
      type: 'url_responds',
      url: 'https://api.example.com/health',
      expected_status: 200,
    });
    expect(result.valid).toBe(true);

    const noUrl = validateHealthCheck({ type: 'url_responds' });
    expect(noUrl.valid).toBe(false);
  });

  it('should validate file_exists checks', () => {
    const result = validateHealthCheck({ type: 'file_exists', path: '/tmp/test' });
    expect(result.valid).toBe(true);

    const noPath = validateHealthCheck({ type: 'file_exists' });
    expect(noPath.valid).toBe(false);
  });

  it('should validate command_succeeds with whitelist', () => {
    const result = validateHealthCheck({ type: 'command_succeeds', command: 'which npm' });
    expect(result.valid).toBe(true);

    // Should reject non-whitelisted commands
    const badCommand = validateHealthCheck({ type: 'command_succeeds', command: 'rm -rf /' });
    expect(badCommand.valid).toBe(false);
    expect(badCommand.error).toContain('not whitelisted');
  });

  it('should validate heartbeat_fresh checks', () => {
    const result = validateHealthCheck({ type: 'heartbeat_fresh', max_age: '24h' });
    expect(result.valid).toBe(true);

    const invalidFormat = validateHealthCheck({ type: 'heartbeat_fresh', max_age: 'invalid' });
    expect(invalidFormat.valid).toBe(false);
  });

  it('should execute env_exists checks', async () => {
    process.env.TEST_VAR = 'test';
    const result = await executeHealthCheck({ type: 'env_exists', name: 'TEST_VAR' });
    expect(result.status).toBe('pass');
    expect(result.message).toContain('TEST_VAR');
  });

  it('should execute env_equals checks', async () => {
    process.env.TEST_ENV = 'production';
    const result = await executeHealthCheck({ type: 'env_equals', name: 'TEST_ENV', value: 'production' });
    expect(result.status).toBe('pass');

    const mismatch = await executeHealthCheck({ type: 'env_equals', name: 'TEST_ENV', value: 'staging' });
    expect(mismatch.status).toBe('fail');
  });

  it('should execute file_exists checks', async () => {
    const result = await executeHealthCheck({ type: 'file_exists', path: '/etc/hosts' });
    expect(result.status).toBe('pass');

    const missing = await executeHealthCheck({ type: 'file_exists', path: '/nonexistent' });
    expect(missing.status).toBe('fail');
  });

  it('should reject harmful commands', async () => {
    const result = await executeHealthCheck({ type: 'command_succeeds', command: 'rm -rf /tmp' });
    expect(result.message).toContain('not whitelisted');
  });

  it('should migrate recipe format', () => {
    const recipe = {
      id: 'test',
      health_checks: [
        { type: 'env_exists', name: 'API_KEY' },
        { type: 'url_responds', url: 'https://api.example.com' },
      ],
    };

    const checks = migrateRecipeHealthChecks(recipe);
    expect(checks.length).toBe(2);
    expect(checks[0].type).toBe('env_exists');
  });
});
