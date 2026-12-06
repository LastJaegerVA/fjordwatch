// Reads the bug check code and parameters straight from a Windows kernel
// crash dump header, without needing a debugger.
const NAMES = {
  0x0a: 'IRQL_NOT_LESS_OR_EQUAL', 0x1a: 'MEMORY_MANAGEMENT', 0x1e: 'KMODE_EXCEPTION_NOT_HANDLED',
  0x3b: 'SYSTEM_SERVICE_EXCEPTION', 0x50: 'PAGE_FAULT_IN_NONPAGED_AREA', 0x7e: 'SYSTEM_THREAD_EXCEPTION_NOT_HANDLED',
  0x7f: 'UNEXPECTED_KERNEL_MODE_TRAP', 0x9f: 'DRIVER_POWER_STATE_FAILURE', 0xa: 'IRQL_NOT_LESS_OR_EQUAL',
  0xc2: 'BAD_POOL_CALLER', 0xd1: 'DRIVER_IRQL_NOT_LESS_OR_EQUAL', 0xef: 'CRITICAL_PROCESS_DIED',
  0x101: 'CLOCK_WATCHDOG_TIMEOUT', 0x109: 'CRITICAL_STRUCTURE_CORRUPTION', 0x116: 'VIDEO_TDR_FAILURE',
  0x117: 'VIDEO_TDR_TIMEOUT_DETECTED', 0x124: 'WHEA_UNCORRECTABLE_ERROR', 0x133: 'DPC_WATCHDOG_VIOLATION',
  0x139: 'KERNEL_SECURITY_CHECK_FAILURE', 0x13a: 'KERNEL_MODE_HEAP_CORRUPTION', 0x154: 'UNEXPECTED_STORE_EXCEPTION',
  0x1000007e: 'SYSTEM_THREAD_EXCEPTION_NOT_HANDLED_M', 0x1000008e: 'KERNEL_MODE_EXCEPTION_NOT_HANDLED_M',
};

function parseMinidumpHeader(buf) {
  if (!buf || buf.length < 0x60) return null;
  const sig = buf.toString('ascii', 0, 4);
  const valid = buf.toString('ascii', 4, 8);
  if (sig !== 'PAGE') return null;
  let code;
  let params;
  if (valid === 'DU64') {
    code = buf.readUInt32LE(0x38);
    params = [0x40, 0x48, 0x50, 0x58].map((o) => '0x' + buf.readBigUInt64LE(o).toString(16).toUpperCase());
  } else if (valid === 'DUMP') {
    code = buf.readUInt32LE(0x20);
    params = [0x24, 0x28, 0x2c, 0x30].map((o) => '0x' + buf.readUInt32LE(o).toString(16).toUpperCase());
  } else {
    return null;
  }
  return {
    code,
    codeHex: '0x' + code.toString(16).toUpperCase().padStart(8, '0'),
    name: NAMES[code] || '',
    params,
  };
}

module.exports = { parseMinidumpHeader, BUGCHECK_NAMES: NAMES };
