'use strict';

function systemEnvironment() {
  const allowed = new Set(['path', 'systemroot', 'windir', 'systemdrive', 'home', 'userprofile',
    'tmp', 'temp', 'tmpdir', 'lang', 'lc_all', 'tz', 'electron_run_as_node']);
  if (process.env.JUEE_ANDROID_RUNTIME) {
    allowed.add('ld_library_path');
    allowed.add('juee_android_argon2');
    allowed.add('node_extra_ca_certs');
  }
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toLowerCase())));
}

module.exports = { systemEnvironment };
