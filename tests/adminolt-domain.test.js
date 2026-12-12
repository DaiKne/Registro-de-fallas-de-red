import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXCLUDED_OLT_NAMES,
  MONITORED_HUB_ONUS,
  isExcludedOltName,
  filterMonitoredOlts,
  normalizeOltEntry,
  normalizeHubOnuStatus,
  normalizeHubOnuEntry,
  computeAdminOltStats,
  filterAdminOltItems,
  buildAdminOltStateMap,
  detectAdminOltStateChanges,
  buildAdminOltChangeFingerprint,
} from '../js/domain/adminOlt.js';

describe('adminOlt domain - OLT exclusions and catalog filtering', () => {
  it('defines the exact 4 excluded OLT names as a frozen array', () => {
    assert.equal(Object.isFrozen(EXCLUDED_OLT_NAMES), true);
    assert.deepEqual(EXCLUDED_OLT_NAMES, [
      'OLT1-R1-CGNAT1-CRPN',
      'OLT2-R1-CGNAT1-CRPN',
      'OLT2-Z2-ATAMO',
      'OLT1-R2-CGNAT1-CRPN',
    ]);
  });

  it('matches excluded OLT names case- and whitespace-insensitively', () => {
    assert.equal(isExcludedOltName('OLT1-R1-CGNAT1-CRPN'), true);
    assert.equal(isExcludedOltName('  olt2-r1-cgnat1-crpn  '), true);
    assert.equal(isExcludedOltName('Olt2-Z2-Atamo'), true);
    assert.equal(isExcludedOltName('olt1-r2-cgnat1-crpn '), true);
    assert.equal(isExcludedOltName('OLT-HUAWEI-CARUPANO'), false);
    assert.equal(isExcludedOltName(''), false);
    assert.equal(isExcludedOltName(null), false);
  });

  it('filters out the 4 excluded OLTs and keeps all others (including new OLTs) sorted in Spanish locale', () => {
    const rawOlts = [
      { id: 1, name: 'OLT1-R1-CGNAT1-CRPN' },
      { id: 2, name: '  olt2-z2-atamo ' },
      { id: 3, name: 'OLT-ZONA-NUEVA' },
      { id: 4, name: 'OLT2-R1-CGNAT1-CRPN' },
      { id: 5, name: 'OLT-CARUPANO' },
      { id: 6, name: 'OLT1-R2-CGNAT1-CRPN' },
      { id: 7, name: 'OLT-ATAMO' },
    ];

    const filtered = filterMonitoredOlts(rawOlts);
    assert.deepEqual(
      filtered.map((o) => o.name),
      ['OLT-ATAMO', 'OLT-CARUPANO', 'OLT-ZONA-NUEVA']
    );
    // Does not mutate input
    assert.equal(rawOlts.length, 7);
    assert.deepEqual(filterMonitoredOlts(null), []);
  });
});

describe('adminOlt domain - normalizeOltEntry', () => {
  it('strips credentials, raw HTML, and unexpected fields while normalizing online OLT status', () => {
    const rawCatalog = {
      id: 15,
      name: '  OLT-HUAWEI-CARUPANO  ',
      total_onus: '1240',
      username: 'secret-admin',
      password: 'secret-password',
      host: '10.0.0.1',
      ssh_port: 2222,
      olt: '<a href="/olt/15">OLT-HUAWEI-CARUPANO</a>',
      actions: '<button onclick="deleteOlt(15)">Delete</button>',
    };
    const liveStatus = {
      online: true,
      uptime: '14d 3h',
      uptime_full: '14 days, 3 hours, 12 minutes',
      updated_at: '2026-12-12 16:00:00',
    };

    const normalized = normalizeOltEntry(rawCatalog, liveStatus);

    assert.deepEqual(normalized, {
      id: 15,
      key: 'olt:15',
      name: 'OLT-HUAWEI-CARUPANO',
      statusCode: 'online',
      statusLabel: 'Online',
      totalOnus: 1240,
      uptime: '14 days, 3 hours, 12 minutes',
      uptimeShort: '14d 3h',
      updatedAt: '2026-12-12 16:00:00',
    });

    for (const forbidden of ['username', 'password', 'host', 'ssh_port', 'olt', 'actions']) {
      assert.equal(Object.hasOwn(normalized, forbidden), false);
    }
  });

  it('normalizes offline, timedOut, and unknown OLT states safely', () => {
    const catalog = { id: 8, name: 'OLT-MARIÑO', total_onus: -5 };

    assert.deepEqual(
      normalizeOltEntry(catalog, {
        online: false,
        timedOut: false,
        uptime: '1d',
        updated_at: '2026-12-12 16:05:00',
      }),
      {
        id: 8,
        key: 'olt:8',
        name: 'OLT-MARIÑO',
        statusCode: 'offline',
        statusLabel: 'Offline',
        totalOnus: 0,
        uptime: '—',
        uptimeShort: '—',
        updatedAt: '2026-12-12 16:05:00',
      }
    );

    assert.deepEqual(
      normalizeOltEntry(catalog, {
        online: false,
        timedOut: true,
        updated_at: '2026-12-12 16:06:00',
      }),
      {
        id: 8,
        key: 'olt:8',
        name: 'OLT-MARIÑO',
        statusCode: 'offline',
        statusLabel: 'Offline (sin respuesta)',
        totalOnus: 0,
        uptime: '—',
        uptimeShort: '—',
        updatedAt: '2026-12-12 16:06:00',
      }
    );

    assert.deepEqual(normalizeOltEntry(catalog, null), {
      id: 8,
      key: 'olt:8',
      name: 'OLT-MARIÑO',
      statusCode: 'unknown',
      statusLabel: 'Desconocido',
      totalOnus: 0,
      uptime: '—',
      uptimeShort: '—',
      updatedAt: '',
    });

    assert.deepEqual(normalizeOltEntry({ id: 'invalid', name: 'X' }, { online: 'yes' }), {
      id: 0,
      key: 'olt:0',
      name: 'X',
      statusCode: 'unknown',
      statusLabel: 'Desconocido',
      totalOnus: 0,
      uptime: '—',
      uptimeShort: '—',
      updatedAt: '',
    });
  });
});

describe('adminOlt domain - MONITORED_HUB_ONUS & normalizeHubOnuEntry', () => {
  it('defines the exact 4 monitored HUB ONUs as a frozen array', () => {
    assert.equal(Object.isFrozen(MONITORED_HUB_ONUS), true);
    assert.deepEqual(MONITORED_HUB_ONUS, [
      {
        key: 'hub-isleta',
        sourceName: '4861-Kelvin-Rodriguez-HUB-Tortu',
        displayName: 'HUB - Isleta',
      },
      {
        key: 'hub-boca-de-rio',
        sourceName: '17938-WAVE-HUB-BDR',
        displayName: 'HUB - Boca de Rio',
      },
      {
        key: 'hub-boca-de-pozo',
        sourceName: '17992-HUB-BDPZ',
        displayName: 'HUB - Boca de Pozo',
      },
      {
        key: 'hub-boca-de-pozo-corpoelec',
        sourceName: '17993-BDPZ-CORPOELEC',
        displayName: 'HUB - Boca de Pozo - Corpoelec',
      },
    ]);
  });

  it('normalizes HUB ONU statuses: Online, fault strings, and missing/empty', () => {
    assert.deepEqual(normalizeHubOnuStatus('  online '), {
      statusCode: 'online',
      statusLabel: 'Online',
      statusRaw: 'online',
    });
    assert.deepEqual(normalizeHubOnuStatus('Power fail'), {
      statusCode: 'offline',
      statusLabel: 'Power fail',
      statusRaw: 'Power fail',
    });
    assert.deepEqual(normalizeHubOnuStatus('LOS'), {
      statusCode: 'offline',
      statusLabel: 'LOS',
      statusRaw: 'LOS',
    });
    assert.deepEqual(normalizeHubOnuStatus('Offline'), {
      statusCode: 'offline',
      statusLabel: 'Offline',
      statusRaw: 'Offline',
    });
    assert.deepEqual(normalizeHubOnuStatus('  '), {
      statusCode: 'unknown',
      statusLabel: 'No encontrada',
      statusRaw: '',
    });
    assert.deepEqual(normalizeHubOnuStatus(null), {
      statusCode: 'unknown',
      statusLabel: 'No encontrada',
      statusRaw: '',
    });
  });

  it('normalizes HUB ONU rows and strips subscriber PII', () => {
    const target = MONITORED_HUB_ONUS[0];
    const rawRow = {
      id: 4861,
      name: '4861-Kelvin-Rodriguez-HUB-Tortu',
      olt__name: 'OLT-HUAWEI-PORLAMAR',
      status: 'Power fail',
      phone: '+58-412-0000000',
      address: 'Calle Principal #10',
      latitude: '10.999',
      longitude: '-63.888',
      sn: 'HWTC12345678',
      wan_ip_onu: '192.168.100.2',
      comment: 'Cliente VIP',
    };

    const normalized = normalizeHubOnuEntry(target, rawRow);
    assert.deepEqual(normalized, {
      key: 'hub-isleta',
      stateKey: 'onu:hub-isleta',
      sourceName: '4861-Kelvin-Rodriguez-HUB-Tortu',
      displayName: 'HUB - Isleta',
      onuId: 4861,
      oltName: 'OLT-HUAWEI-PORLAMAR',
      statusCode: 'offline',
      statusLabel: 'Power fail',
      statusRaw: 'Power fail',
    });

    for (const pii of ['phone', 'address', 'latitude', 'longitude', 'sn', 'wan_ip_onu', 'comment']) {
      assert.equal(Object.hasOwn(normalized, pii), false);
    }

    const missing = normalizeHubOnuEntry(MONITORED_HUB_ONUS[1], null);
    assert.deepEqual(missing, {
      key: 'hub-boca-de-rio',
      stateKey: 'onu:hub-boca-de-rio',
      sourceName: '17938-WAVE-HUB-BDR',
      displayName: 'HUB - Boca de Rio',
      onuId: null,
      oltName: '',
      statusCode: 'unknown',
      statusLabel: 'No encontrada',
      statusRaw: '',
    });
  });

  it('prefers non-empty status_onu over status when both fields are present in rawRow', () => {
    const htmlStatusRow = {
      id: 4861,
      name: '4861-Kelvin-Rodriguez-HUB-Tortu',
      olt__name: 'OLT-HUAWEI-PORLAMAR',
      status: '<span class="badge">HTML</span>',
      status_onu: 'Online',
    };
    const normalizedOnline = normalizeHubOnuEntry(MONITORED_HUB_ONUS[0], htmlStatusRow);
    assert.equal(normalizedOnline.statusCode, 'online');
    assert.equal(normalizedOnline.statusLabel, 'Online');
    assert.equal(normalizedOnline.statusRaw, 'Online');

    const flagStatusRow = {
      id: 17938,
      name: '17938-WAVE-HUB-BDR',
      olt__name: 'OLT-ATAMO',
      status: '1',
      status_onu: 'Power fail',
    };
    const normalizedPowerFail = normalizeHubOnuEntry(MONITORED_HUB_ONUS[1], flagStatusRow);
    assert.equal(normalizedPowerFail.statusCode, 'offline');
    assert.equal(normalizedPowerFail.statusLabel, 'Power fail');
    assert.equal(normalizedPowerFail.statusRaw, 'Power fail');

    const emptyStatusOnuFallback = normalizeHubOnuEntry(MONITORED_HUB_ONUS[2], {
      id: 17992,
      name: '17992-HUB-BDPZ',
      olt__name: 'OLT-ATAMO',
      status: 'LOS',
      status_onu: '   ',
    });
    assert.equal(emptyStatusOnuFallback.statusCode, 'offline');
    assert.equal(emptyStatusOnuFallback.statusLabel, 'LOS');
    assert.equal(emptyStatusOnuFallback.statusRaw, 'LOS');
  });
});

describe('adminOlt domain - computeAdminOltStats & filterAdminOltItems', () => {
  const sampleOlts = [
    normalizeOltEntry({ id: 1, name: 'OLT-A', total_onus: 100 }, { online: true }),
    normalizeOltEntry({ id: 2, name: 'OLT-B', total_onus: 50 }, { online: false, timedOut: false }),
    normalizeOltEntry({ id: 3, name: 'OLT-C', total_onus: 25 }, null),
  ];

  const sampleHubs = [
    normalizeHubOnuEntry(MONITORED_HUB_ONUS[0], { id: 4861, olt__name: 'OLT-A', status: 'Online' }),
    normalizeHubOnuEntry(MONITORED_HUB_ONUS[1], { id: 17938, olt__name: 'OLT-B', status: 'Power fail' }),
    normalizeHubOnuEntry(MONITORED_HUB_ONUS[2], { id: 17992, olt__name: 'OLT-B', status: 'LOS' }),
    normalizeHubOnuEntry(MONITORED_HUB_ONUS[3], null),
  ];

  it('computes summary stats accurately across OLTs and HUB ONUs', () => {
    assert.deepEqual(computeAdminOltStats({ olts: sampleOlts, hubOnus: sampleHubs }), {
      totalOlts: 3,
      oltsOnline: 1,
      oltsOffline: 1,
      oltsUnknown: 1,
      totalOnus: 175,
      totalHubs: 4,
      hubsOnline: 1,
      hubsOffline: 2,
      hubsUnknown: 1,
    });
    assert.deepEqual(computeAdminOltStats({}), {
      totalOlts: 0,
      oltsOnline: 0,
      oltsOffline: 0,
      oltsUnknown: 0,
      totalOnus: 0,
      totalHubs: 0,
      hubsOnline: 0,
      hubsOffline: 0,
      hubsUnknown: 0,
    });
  });

  it('filters OLTs and HUB ONUs by status and case-insensitive query', () => {
    const offlineOnly = filterAdminOltItems(
      { olts: sampleOlts, hubOnus: sampleHubs },
      { status: 'offline' }
    );
    assert.deepEqual(offlineOnly.olts.map((o) => o.key), ['olt:2']);
    assert.deepEqual(offlineOnly.hubOnus.map((h) => h.key), [
      'hub-boca-de-rio',
      'hub-boca-de-pozo',
    ]);

    const queryPower = filterAdminOltItems(
      { olts: sampleOlts, hubOnus: sampleHubs },
      { query: 'power fail' }
    );
    assert.equal(queryPower.olts.length, 0);
    assert.deepEqual(queryPower.hubOnus.map((h) => h.key), ['hub-boca-de-rio']);

    const queryOltB = filterAdminOltItems(
      { olts: sampleOlts, hubOnus: sampleHubs },
      { query: 'olt-b' }
    );
    assert.deepEqual(queryOltB.olts.map((o) => o.key), ['olt:2']);
    assert.deepEqual(queryOltB.hubOnus.map((h) => h.key), [
      'hub-boca-de-rio',
      'hub-boca-de-pozo',
    ]);

    const querySourceName = filterAdminOltItems(
      { olts: sampleOlts, hubOnus: sampleHubs },
      { query: 'kelvin-rodriguez' }
    );
    assert.deepEqual(querySourceName.hubOnus.map((h) => h.key), ['hub-isleta']);
  });
});

describe('adminOlt domain - state map, change detection & fingerprint', () => {
  it('builds state map preserving prior known state when current reading is unknown', () => {
    const initialSnapshot = {
      olts: [
        normalizeOltEntry({ id: 1, name: 'OLT-A' }, { online: true }),
        normalizeOltEntry({ id: 2, name: 'OLT-B' }, null),
      ],
      hubOnus: [
        normalizeHubOnuEntry(MONITORED_HUB_ONUS[0], { id: 4861, status: 'Online' }),
      ],
    };

    const map1 = buildAdminOltStateMap(initialSnapshot);
    assert.deepEqual(map1, {
      'olt:1': { kind: 'olt', name: 'OLT-A', statusCode: 'online', statusLabel: 'Online' },
      'olt:2': { kind: 'olt', name: 'OLT-B', statusCode: 'unknown', statusLabel: 'Desconocido' },
      'onu:hub-isleta': {
        kind: 'onu',
        name: 'HUB - Isleta',
        statusCode: 'online',
        statusLabel: 'Online',
      },
    });

    const transientUnknownSnapshot = {
      olts: [
        normalizeOltEntry({ id: 1, name: 'OLT-A' }, null),
        normalizeOltEntry({ id: 2, name: 'OLT-B' }, { online: false }),
      ],
      hubOnus: [
        normalizeHubOnuEntry(MONITORED_HUB_ONUS[0], null),
      ],
    };

    const map2 = buildAdminOltStateMap(transientUnknownSnapshot, map1);
    assert.deepEqual(map2['olt:1'], {
      kind: 'olt',
      name: 'OLT-A',
      statusCode: 'online',
      statusLabel: 'Online',
    });
    assert.deepEqual(map2['olt:2'], {
      kind: 'olt',
      name: 'OLT-B',
      statusCode: 'offline',
      statusLabel: 'Offline',
    });
    assert.deepEqual(map2['onu:hub-isleta'], {
      kind: 'onu',
      name: 'HUB - Isleta',
      statusCode: 'online',
      statusLabel: 'Online',
    });
  });

  it('detects state changes including Online -> Power fail and Power fail -> LOS, ignoring unknown and brand-new items', () => {
    const prevMap = {
      'olt:1': { kind: 'olt', name: 'OLT-A', statusCode: 'online', statusLabel: 'Online' },
      'olt:2': { kind: 'olt', name: 'OLT-B', statusCode: 'unknown', statusLabel: 'Desconocido' },
      'onu:hub-isleta': {
        kind: 'onu',
        name: 'HUB - Isleta',
        statusCode: 'online',
        statusLabel: 'Online',
      },
      'onu:hub-boca-de-rio': {
        kind: 'onu',
        name: 'HUB - Boca de Rio',
        statusCode: 'offline',
        statusLabel: 'Power fail',
      },
      'onu:hub-boca-de-pozo': {
        kind: 'onu',
        name: 'HUB - Boca de Pozo',
        statusCode: 'online',
        statusLabel: 'Online',
      },
    };

    const nextSnapshot = {
      olts: [
        normalizeOltEntry({ id: 1, name: 'OLT-A' }, { online: false, timedOut: true }),
        normalizeOltEntry({ id: 2, name: 'OLT-B' }, { online: true }), // prev was unknown -> ignore
        normalizeOltEntry({ id: 99, name: 'OLT-NEW' }, { online: false }), // brand new -> ignore
      ],
      hubOnus: [
        normalizeHubOnuEntry(MONITORED_HUB_ONUS[0], { id: 4861, status: 'Power fail' }),
        normalizeHubOnuEntry(MONITORED_HUB_ONUS[1], { id: 17938, status: 'LOS' }),
        normalizeHubOnuEntry(MONITORED_HUB_ONUS[2], null), // current is unknown -> ignore
      ],
    };

    const changes = detectAdminOltStateChanges(prevMap, nextSnapshot);
    assert.deepEqual(changes, [
      {
        itemKey: 'olt:1',
        kind: 'olt',
        name: 'OLT-A',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'offline',
        nextStatusLabel: 'Offline (sin respuesta)',
      },
      {
        itemKey: 'onu:hub-isleta',
        kind: 'onu',
        name: 'HUB - Isleta',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'offline',
        nextStatusLabel: 'Power fail',
      },
      {
        itemKey: 'onu:hub-boca-de-rio',
        kind: 'onu',
        name: 'HUB - Boca de Rio',
        prevStatusCode: 'offline',
        prevStatusLabel: 'Power fail',
        nextStatusCode: 'offline',
        nextStatusLabel: 'LOS',
      },
    ]);
  });

  it('produces an order-independent deterministic fingerprint for state changes', () => {
    const changeA = {
      itemKey: 'olt:1',
      kind: 'olt',
      name: 'OLT-A',
      prevStatusCode: 'online',
      prevStatusLabel: 'Online',
      nextStatusCode: 'offline',
      nextStatusLabel: 'Offline',
    };
    const changeB = {
      itemKey: 'onu:hub-boca-de-rio',
      kind: 'onu',
      name: 'HUB - Boca de Rio',
      prevStatusCode: 'offline',
      prevStatusLabel: 'Power fail',
      nextStatusCode: 'offline',
      nextStatusLabel: 'LOS',
    };

    const fp1 = buildAdminOltChangeFingerprint([changeA, changeB]);
    const fp2 = buildAdminOltChangeFingerprint([changeB, changeA]);

    assert.ok(fp1.length > 0);
    assert.equal(fp1, fp2);
    assert.equal(buildAdminOltChangeFingerprint([]), '');
  });
});
