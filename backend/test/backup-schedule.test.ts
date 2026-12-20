import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const config = { BACKUP_S3_BUCKET: 'example-backups', BACKUP_S3_REGION: 'ap-southeast-1',
  BACKUP_S3_OWNER: '123456789012', BACKUP_S3_PROFILE: 'test-only' };

test('the backup uploader checks the exact bucket, checksum, version and retention and retries a lost verification', async t => {
  const { awsLock } = await import('../../scripts/backup-schedule.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'juee-storage-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'sample.juee-backup');
  await writeFile(file, 'test bytes');
  const checksum = createHash('sha256').update('test bytes').digest('base64');
  const receipt = async () => JSON.parse(await readFile(file + '.s3.json', 'utf8'));
  const operations: string[] = [];
  let until = '';
  let mode = 'GOVERNANCE';
  const run = async (program: string, args: string[], options: { env: Record<string, string> }) => {
    const option = (key: string) => args[args.indexOf(key) + 1];
    assert.equal(program, 'aws');
    assert.equal(option('--expected-bucket-owner'), config.BACKUP_S3_OWNER);
    assert.equal(option('--key'), 'juee/sample.juee-backup');
    assert.equal(options.env.BACKUP_ENCRYPTION_KEY, undefined);
    operations.push(args[1]);
    if (args[1] === 'put-object') {
      assert.equal(option('--checksum-sha256'), checksum);
      assert.equal(option('--if-none-match'), '*');
      assert.equal(option('--object-lock-mode'), 'COMPLIANCE');
      until = option('--object-lock-retain-until-date');
      assert.ok(Date.parse(until) > Date.now() + 29 * 86400000);
      return { stdout: JSON.stringify({ VersionId: 'version-one', ChecksumSHA256: checksum }) };
    }
    assert.equal(args[1], 'get-object-retention');
    assert.equal(option('--version-id'), 'version-one');
    return { stdout: JSON.stringify({ Retention: { Mode: mode, RetainUntilDate: until } }) };
  };
  await assert.rejects(awsLock(file, config, run), /verification/);
  assert.equal((await receipt()).verified, undefined);
  mode = 'COMPLIANCE';
  await awsLock(file, config, run);
  assert.deepEqual(operations, ['put-object', 'get-object-retention', 'get-object-retention']);
  assert.equal((await receipt()).verified, true);
  await assert.rejects(awsLock(file, { ...config, BACKUP_S3_BUCKET: 'another-test' },
    async () => ({ stdout: JSON.stringify({ VersionId: 'version-two', ChecksumSHA256: 'wrong' }) })), /verification/);
  assert.equal((await receipt()).version, 'version-one');
});
