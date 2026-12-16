import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const getPool = vi.fn();
const rebuildServiceTopology = vi.fn();
vi.mock('../db', () => ({ getPool: () => getPool() }));
vi.mock('./read-published', () => ({ rebuildServiceTopology: (p: unknown) => rebuildServiceTopology(p) }));

const saved = { ...process.env };
beforeEach(() => {
  getPool.mockReset();
  rebuildServiceTopology.mockReset();
  process.env.AURORA_ENDPOINT = 'db.internal';
  process.env.AURORA_USER = 'awsops_worker';
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

it.each([undefined, '', 'self', '12345', ' 1111111111112 '])(
  'refuses to publish before any read when HOST_ACCOUNT_ID is %j',
  async (value) => {
    if (value === undefined) delete process.env.HOST_ACCOUNT_ID;
    else process.env.HOST_ACCOUNT_ID = value;
    const { publishHost } = await import('./cli');
    await expect(publishHost()).rejects.toThrow('publisher_host_account_required');
    expect(getPool).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith('[service-topology] publisher_host_account_required');
  },
);

it('publishes with a 12-digit host account and always ends the pool', async () => {
  process.env.HOST_ACCOUNT_ID = '111111111111';
  const end = vi.fn(async () => {});
  getPool.mockReturnValue({ end });
  rebuildServiceTopology.mockResolvedValue({ outcome: 'published' });
  const { publishHost } = await import('./cli');
  await expect(publishHost()).resolves.toEqual({ outcome: 'published' });
  expect(end).toHaveBeenCalledOnce();
});
