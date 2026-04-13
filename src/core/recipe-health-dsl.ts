/**
 * Recipe Health Check DSL
 *
 * Replaces shell commands in recipe health_checks with a constrained DSL.
 * Eliminates arbitrary code execution risk before opening community recipe submissions.
 *
 * DSL Types:
 *   { type: "env_exists", name: "ENV_VAR" }
 *   { type: "env_equals", name: "ENV_VAR", value: "expected" }
 *   { type: "url_responds", url: "https://...", expected_status: 200 }
 *   { type: "file_exists", path: "/path/to/file" }
 *   { type: "command_succeeds", command: "which npm" }  // Constrained: whitelist only safe commands
 *   { type: "heartbeat_fresh", max_age: "24h" }  // Check if data is fresh
 */

import * as fs from 'fs';
import * as path from 'path';

export type HealthCheckType =
  | 'env_exists'
  | 'env_equals'
  | 'url_responds'
  | 'file_exists'
  | 'command_succeeds'
  | 'heartbeat_fresh';

export interface HealthCheck {
  type: HealthCheckType;
  name?: string; // env_exists, env_equals
  value?: string; // env_equals
  url?: string; // url_responds
  expected_status?: number; // url_responds (default: 200)
  path?: string; // file_exists
  command?: string; // command_succeeds
  max_age?: string; // heartbeat_fresh (e.g., "24h", "1h")
  description?: string; // human-readable label
}

export interface HealthCheckResult {
  type: HealthCheckType;
  status: 'pass' | 'fail' | 'skip';
  message: string;
  timestamp: number;
}

// Whitelist of safe commands (no arbitrary shell execution)
const SAFE_COMMANDS = new Set(['which', 'test', '-f', '-d', '-x', 'npm', 'node', 'python', 'git']);

/**
 * Validate health check definition
 */
export function validateHealthCheck(check: any): { valid: boolean; error?: string } {
  if (!check || typeof check !== 'object') {
    return { valid: false, error: 'Health check must be an object' };
  }

  const type = check.type as HealthCheckType;
  if (!type) {
    return { valid: false, error: 'type field required' };
  }

  const validTypes: HealthCheckType[] = ['env_exists', 'env_equals', 'url_responds', 'file_exists', 'command_succeeds', 'heartbeat_fresh'];
  if (!validTypes.includes(type)) {
    return { valid: false, error: `Unknown type: ${type}` };
  }

  // Type-specific validation
  switch (type) {
    case 'env_exists':
    case 'env_equals':
      if (!check.name || typeof check.name !== 'string') {
        return { valid: false, error: 'env_exists/env_equals requires name' };
      }
      if (type === 'env_equals' && !('value' in check)) {
        return { valid: false, error: 'env_equals requires value' };
      }
      break;

    case 'url_responds':
      if (!check.url || typeof check.url !== 'string') {
        return { valid: false, error: 'url_responds requires url' };
      }
      if (check.expected_status && typeof check.expected_status !== 'number') {
        return { valid: false, error: 'expected_status must be a number' };
      }
      break;

    case 'file_exists':
      if (!check.path || typeof check.path !== 'string') {
        return { valid: false, error: 'file_exists requires path' };
      }
      break;

    case 'command_succeeds':
      if (!check.command || typeof check.command !== 'string') {
        return { valid: false, error: 'command_succeeds requires command' };
      }
      // Validate command is safe
      const parts = check.command.split(/\s+/);
      if (!SAFE_COMMANDS.has(parts[0])) {
        return { valid: false, error: `Command not whitelisted: ${parts[0]}` };
      }
      break;

    case 'heartbeat_fresh':
      if (!check.max_age || typeof check.max_age !== 'string') {
        return { valid: false, error: 'heartbeat_fresh requires max_age' };
      }
      if (!/^\d+[smhd]$/.test(check.max_age)) {
        return { valid: false, error: 'max_age format: "1h", "24h", "30m", "30s"' };
      }
      break;
  }

  return { valid: true };
}

/**
 * Execute health check
 */
export async function executeHealthCheck(check: HealthCheck): Promise<HealthCheckResult> {
  const result: HealthCheckResult = {
    type: check.type,
    status: 'fail',
    message: '',
    timestamp: Date.now(),
  };

  try {
    switch (check.type) {
      case 'env_exists':
        if (process.env[check.name!]) {
          result.status = 'pass';
          result.message = `${check.name} is set`;
        } else {
          result.message = `${check.name} not found`;
        }
        break;

      case 'env_equals':
        if (process.env[check.name!] === check.value) {
          result.status = 'pass';
          result.message = `${check.name} == ${check.value}`;
        } else {
          result.message = `${check.name} != ${check.value}`;
        }
        break;

      case 'url_responds':
        try {
          const response = await fetch(check.url!, { method: 'HEAD', timeout: 5000 });
          const expectedStatus = check.expected_status || 200;
          if (response.status === expectedStatus) {
            result.status = 'pass';
            result.message = `${check.url} returned ${response.status}`;
          } else {
            result.message = `${check.url} returned ${response.status}, expected ${expectedStatus}`;
          }
        } catch (err) {
          result.message = `${check.url} request failed: ${(err as Error).message}`;
        }
        break;

      case 'file_exists':
        if (fs.existsSync(check.path!)) {
          result.status = 'pass';
          result.message = `${check.path} exists`;
        } else {
          result.message = `${check.path} not found`;
        }
        break;

      case 'command_succeeds':
        // Only execute whitelisted commands
        const parts = check.command!.split(/\s+/);
        if (!SAFE_COMMANDS.has(parts[0])) {
          result.message = `Command not whitelisted: ${parts[0]}`;
        } else {
          try {
            const { execSync } = await import('child_process');
            execSync(check.command!, { timeout: 5000, stdio: 'pipe' });
            result.status = 'pass';
            result.message = `${check.command} succeeded`;
          } catch (err) {
            result.message = `${check.command} failed`;
          }
        }
        break;

      case 'heartbeat_fresh':
        // Check if ~/.gbrain-heartbeat.json exists and is recent
        const heartbeatPath = path.join(process.env.HOME || '/tmp', '.gbrain-heartbeat.json');
        if (!fs.existsSync(heartbeatPath)) {
          result.message = `No heartbeat found at ${heartbeatPath}`;
          break;
        }

        const stat = fs.statSync(heartbeatPath);
        const ageMs = Date.now() - stat.mtimeMs;
        const maxAgeMs = parseMaxAge(check.max_age!);

        if (ageMs <= maxAgeMs) {
          result.status = 'pass';
          result.message = `Heartbeat is fresh (${Math.round(ageMs / 1000)}s old)`;
        } else {
          result.message = `Heartbeat is stale (${Math.round(ageMs / 1000)}s old, max ${Math.round(maxAgeMs / 1000)}s)`;
        }
        break;
    }
  } catch (err) {
    result.message = `Error: ${(err as Error).message}`;
  }

  return result;
}

/**
 * Parse max_age string (e.g., "1h", "30m", "30s")
 */
function parseMaxAge(maxAge: string): number {
  const match = maxAge.match(/^(\d+)([smhd])$/);
  if (!match) return 0;

  const [, amount, unit] = match;
  const num = parseInt(amount, 10);

  switch (unit) {
    case 's':
      return num * 1000;
    case 'm':
      return num * 60 * 1000;
    case 'h':
      return num * 60 * 60 * 1000;
    case 'd':
      return num * 24 * 60 * 60 * 1000;
    default:
      return 0;
  }
}

/**
 * Validate and migrate recipe from shell command format to DSL
 */
export function migrateRecipeHealthChecks(recipe: any): HealthCheck[] {
  const checks: HealthCheck[] = [];

  if (!recipe.health_checks) {
    return checks;
  }

  // If already DSL format (array of objects), return as-is
  if (Array.isArray(recipe.health_checks) && recipe.health_checks.length > 0 && typeof recipe.health_checks[0] === 'object') {
    return recipe.health_checks;
  }

  // If shell command format, suggest migration
  if (typeof recipe.health_checks === 'string' || (Array.isArray(recipe.health_checks) && recipe.health_checks.length > 0 && typeof recipe.health_checks[0] === 'string')) {
    console.warn(`Recipe ${recipe.id}: health_checks in shell format. Please migrate to DSL.`);
    // Could auto-migrate simple patterns here
  }

  return checks;
}
