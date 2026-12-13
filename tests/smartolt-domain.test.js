import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SMARTOLT_OLT_FALLBACK_NAMES,
  MONITORED_SMARTOLT_HUBS,
  MONITORED_SMARTOLT_SECTORIALES,
  stripHtmlAndDecode,
  normalizeInfraToken,
  matchMonitoredInfra,
  parseOltNamesFromDashboardHtml,
  parseOutageSummarySections,
  parsePonIslandSectionHtml,
  parseVipAffectedHtml,
  parseSignalVariationsHtml,
  parseConfiguredOnuRowsHtml,
  deduplicateVipAffected,
  normalizeSmartOltSnapshot,
  validateSmartOltIngestPayload,
  buildSmartOltStateMap,
  detectSmartOltStateChanges,
  filterNotifiableSmartOltChanges,
  buildSmartOltChangeFingerprint,
  computeSnapshotFreshness,
} from '../js/domain/smartOlt.js';

describe('smartOlt domain - frozen constants', () => {
  it('defines the 9 OLT fallback names as a frozen object', () => {
    assert.equal(Object.isFrozen(SMARTOLT_OLT_FALLBACK_NAMES), true);
    assert.deepEqual(SMARTOLT_OLT_FALLBACK_NAMES, {
      202: 'OLT-HUAWEI-CARUPANO(Wavered)',
      207: 'OLT-HUAWEI-MARIÑO-BLUESKY(Wave)',
      208: 'OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)',
      233: 'OLT-HUAWEI-MGTA-ARISMENDI(Wave)',
      257: 'OLT-HUAWEI-GARCIA-VILLAROSA(Wave)',
      267: 'OLT-HUAWEI-MARIÑO-BLUESKY-II(Wave)',
      270: 'OLT-HUAWEI-MARGARITA-TUBORES(Wave)',
      271: 'OLT-HUAWEI-CARUPANO-II Wave',
      282: 'OLT2-VSOL-R2-ZONA1',
    });
  });

  it('defines the 11 monitored HUBs in exact order as frozen entries', () => {
    assert.equal(Object.isFrozen(MONITORED_SMARTOLT_HUBS), true);
    assert.equal(MONITORED_SMARTOLT_HUBS.length, 11);
    assert.deepEqual(
      MONITORED_SMARTOLT_HUBS.map((h) => h.key),
      [
        'hub-punta-de-piedras-corpoelec',
        'hub-vista-hermosa-corpoelec',
        'hub-punta-de-piedras',
        'hub-vista-hermosa',
        'hub-carupano',
        'hub-villa-rosa-corpoelec',
        'hub-carupano-corpoelec',
        'hub-villa-rosa',
        'hub-atamo-corpoelec',
        'hub-atamo-arismendi',
        'hub-bluesky',
      ]
    );
    for (const hub of MONITORED_SMARTOLT_HUBS) {
      assert.equal(Object.isFrozen(hub), true);
      assert.equal(Object.isFrozen(hub.matchTokens), true);
      assert.equal(Object.isFrozen(hub.excludeTokens), true);
    }
  });

  it('defines the 4 monitored Sectoriales in exact order as frozen entries', () => {
    assert.equal(Object.isFrozen(MONITORED_SMARTOLT_SECTORIALES), true);
    assert.equal(MONITORED_SMARTOLT_SECTORIALES.length, 4);
    assert.deepEqual(
      MONITORED_SMARTOLT_SECTORIALES.map((s) => s.key),
      ['nodo-casa-alta', 'nodo-espartacus', 'nodo-spartasuites', 'nodo-riomar']
    );
    for (const sec of MONITORED_SMARTOLT_SECTORIALES) {
      assert.equal(Object.isFrozen(sec), true);
      assert.equal(Object.isFrozen(sec.matchTokens), true);
      assert.equal(Object.isFrozen(sec.excludeTokens), true);
    }
  });
});

describe('smartOlt domain - text sanitization and infra matching', () => {
  it('strips style/script blocks, removes HTML tags, decodes entities/unicode, and collapses whitespace', () => {
    const raw =
      '<style>.x{color:red}</style><script>alert(1)</script>  <div>Hola &amp; &lt;Mundo&gt; &quot;OK&quot; &#039;Si&#039;&nbsp;&nbsp;\\u00f1</div> ';
    assert.equal(stripHtmlAndDecode(raw), 'Hola & <Mundo> "OK" \'Si\' ñ');
    assert.equal(stripHtmlAndDecode(null), '');
    assert.equal(stripHtmlAndDecode(undefined), '');
  });

  it('normalizes infrastructure tokens consistently', () => {
    assert.equal(normalizeInfraToken('HUB - VISTA - HERMOSA'), 'HUB VISTA HERMOSA');
    assert.equal(normalizeInfraToken('HUB VISTA HERMOSA - CORPOELEC'), 'HUB VISTA HERMOSA CORPOELEC');
    assert.equal(normalizeInfraToken('HUB-PUNTA-DE-PIEDRAS'), 'HUB PUNTA DE PIEDRAS');
    assert.equal(normalizeInfraToken('OLT-HUAWEI-MARIÑO-BLUESKY'), 'OLT HUAWEI MARINO BLUESKY');
  });

  it('matches all 11 HUBs accurately and blocks false positives and CORPOELEC cross-matches', () => {
    const cases = [
      ['WM000100 - 500765967 - HUB-PUNTA-DE-PIEDRAS-CORPOELEC', 'hub-punta-de-piedras-corpoelec'],
      ['WM004565 - 500765967 - HUB VISTA HERMOSA - CORPOELEC', 'hub-vista-hermosa-corpoelec'],
      ['WM000101 - 500765967 - HUB-PUNTA-DE-PIEDRAS', 'hub-punta-de-piedras'],
      ['HUB - VISTA - HERMOSA', 'hub-vista-hermosa'],
      ['WM000102 - 500765967 - HUB-CARUPANO', 'hub-carupano'],
      ['WM000103 - 500765967 - HUB-VILLA-ROSA-CORPOELEC', 'hub-villa-rosa-corpoelec'],
      ['WM000104 - 500765967 - HUB-CARUPANO-CORPOELEC', 'hub-carupano-corpoelec'],
      ['WM000105 - 500765967 - HUB-VILLA-ROSA', 'hub-villa-rosa'],
      ['WM000106 - 500765967 - HUB-ATAMO-CORPOELEC', 'hub-atamo-corpoelec'],
      ['WM000107 - 500765967 - HUB-ATAMO-ARISMENDI', 'hub-atamo-arismendi'],
      ['WM000108 - 500765967 - HUB-BLUESKY', 'hub-bluesky'],
    ];
    for (const [rawName, expectedKey] of cases) {
      const matched = matchMonitoredInfra(rawName, MONITORED_SMARTOLT_HUBS);
      assert.equal(matched?.key, expectedKey, `Expected ${rawName} to match ${expectedKey}`);
    }

    assert.equal(matchMonitoredInfra('HUB CONSULTORES, C.A', MONITORED_SMARTOLT_HUBS), null);
    assert.equal(matchMonitoredInfra('HUBER JOSE PEREZ', MONITORED_SMARTOLT_HUBS), null);
    assert.equal(matchMonitoredInfra('CONDOMINIO HUB CARUPANERO', MONITORED_SMARTOLT_HUBS), null);
  });

  it('matches all 4 Sectoriales accurately and ignores unrelated nodes', () => {
    const cases = [
      ['WM014001 - 500765967 - NODO-CASA-ALTA', 'nodo-casa-alta'],
      ['WM014499 - 500765967 - CORPORACION WAVERED DE VENEZUELA NODO ESPARTACUS', 'nodo-espartacus'],
      ['WM014404 - 500765967 - CORPORACION WAVERED DE VENEZUELA NODO SPARTASUITES', 'nodo-spartasuites'],
      ['WM014406 - 500765967 - CORPORACION WAVERED DE VENEZUELA NODO RIOMAR', 'nodo-riomar'],
    ];
    for (const [rawName, expectedKey] of cases) {
      const matched = matchMonitoredInfra(rawName, MONITORED_SMARTOLT_SECTORIALES);
      assert.equal(matched?.key, expectedKey);
    }
    assert.equal(matchMonitoredInfra('NODO DESCONOCIDO', MONITORED_SMARTOLT_SECTORIALES), null);
  });
});

describe('smartOlt domain - HTML parsers', () => {
  it('parses OLT names from dashboard HTML and strips ID prefix and count badges', () => {
    const html = `
      <ul>
        <li><a href="https://example.test/?olt_id=202">202 - OLT-HUAWEI-CARUPANO(Wavered)</a></li>
        <li><a href="/olts?olt_id=282">282 - OLT2-VSOL-R2-ZONA1 <span class="badge">15</span></a></li>
      </ul>
    `;
    const names = parseOltNamesFromDashboardHtml(html);
    assert.deepEqual(names, {
      202: 'OLT-HUAWEI-CARUPANO(Wavered)',
      282: 'OLT2-VSOL-R2-ZONA1',
    });
  });

  it('parses outage summary sections and detects active vs clear sections', () => {
    const html = `
      <div class="pon-outage-section" data-section="vip" data-lazy-src="vip">
        <div class="pon-outage-section__stats">2</div>
      </div>
      <div class="pon-outage-section" data-section="partial_los" data-lazy-src="partial_los">
        <div class="pon-outage-section__stats pon-outage-section__stats--clear">0</div>
      </div>
      <div class="pon-outage-section" data-section="los" data-lazy-src="los">
        <div class="pon-outage-section__stats">1 PON</div>
      </div>
      <div class="pon-outage-section" data-section="power" data-lazy-src="power">
        <div class="pon-outage-section__stats">3 PONs</div>
      </div>
      <div class="pon-outage-section" data-section="offline" data-lazy-src="offline">
        <div class="pon-outage-section__stats pon-outage-section__stats--clear">0</div>
      </div>
      <div class="pon-signal-degradation-section" data-lazy-src="degradation">
        <div class="alert">1 ONU con degradación</div>
      </div>
    `;
    const summary = parseOutageSummarySections(html);
    assert.deepEqual(summary.activeSections, ['vip', 'los', 'power', 'degradation']);
    assert.equal(summary.hasLazyDegradation, true);
    assert.equal(summary.counts.vip, '2');
    assert.equal(summary.counts.power, '3 PONs');

    const stableHtml = `
      <div class="pon-signal-degradation-section" data-lazy-src="degradation">
        <div class="pon-signal-no-variation">Las señales ópticas son estables</div>
      </div>
    `;
    const stableSummary = parseOutageSummarySections(stableHtml);
    assert.deepEqual(stableSummary.activeSections, []);
    assert.equal(stableSummary.hasLazyDegradation, false);
  });

  it('parses pon-island JSON from outage section HTML into clean plain-text items', () => {
    const payload = [
      {
        olt_id: 208,
        olt_name: '208 - OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)',
        board: 1,
        port: 0,
        zone_name: '<b>El Tirano</b> &amp; Playa',
        total_onus: 40,
        affected_onus: 12,
        affected_percent: 30,
        since_epoch: 1797157800,
        since_label: '15 minutos hace',
        since_title: '13-Dic-2026 10:45:00',
        vips: ['<span>WM005327 - 500765967 - HOTEL VIP</span>'],
      },
      {
        oltId: 282,
        board: '0',
        port: '3',
        zoneName: 'Zona 1',
        totalOnus: 10,
        affectedOnus: 10,
        affectedPercent: 100,
      },
    ];
    const html = `<div><script type="application/json" class="pon-island" data-section="power">${JSON.stringify(
      payload
    )}</script></div>`;

    const items = parsePonIslandSectionHtml('power', html);
    assert.equal(items.length, 2);
    assert.deepEqual(items[0], {
      key: '208:1:0',
      section: 'power',
      oltId: 208,
      oltName: 'OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)',
      board: '1',
      port: '0',
      zoneName: 'El Tirano & Playa',
      totalOnus: 40,
      affectedOnus: 12,
      affectedPercent: 30,
      sinceEpoch: 1797157800,
      sinceLabel: '15 minutos hace',
      sinceTitle: '13-Dic-2026 10:45:00',
      vips: ['WM005327 - 500765967 - HOTEL VIP'],
    });
    assert.equal(items[1].oltName, 'OLT2-VSOL-R2-ZONA1');
    assert.equal(items[1].key, '282:0:3');
  });

  it('parses pon-vip-down-table rows and discards serial numbers', () => {
    const html = `
      <table class="table pon-vip-down-table">
        <tbody>
          <tr>
            <td><span class="alert-onu-ticket-icons" data-onu-id="565481"></span><a href="/onu/view/565481" target="_blank">WM005327 - 500765967 - CLIENTE VIP UNO</a> <span class="text-muted">TESTSN000001</span></td>
            <td><i class="fa fa-plug" style="color:#0064C8"></i> Fallo de energía <span class="text-muted" title="13-Dic-2026 10:30:57">32 minutos hace</span></td>
            <td>208 - OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave) <a href="/diagnostics?olt_id=208&board=1&port=0" target="_blank">1 / 0</a></td>
          </tr>
          <tr>
            <td><span class="alert-onu-ticket-icons" data-onu-id="565999"></span><a href="/onu/view/565999" target="_blank">WM009999 - 500765967 - CLIENTE VIP DOS</a> <span class="text-muted">TESTSN000002</span></td>
            <td><i class="fa fa-chain-broken text-red"></i> Pérdida de señal (LOS) <span class="text-muted" title="13-Dic-2026 11:00:00">5 minutos hace</span></td>
            <td>202 - OLT-HUAWEI-CARUPANO(Wavered) <a href="/diagnostics?olt_id=202&board=0&port=4" target="_blank">0 / 4</a></td>
          </tr>
        </tbody>
      </table>
    `;

    const items = parseVipAffectedHtml(html);
    assert.equal(items.length, 2);
    assert.deepEqual(items[0], {
      key: 'onu:565481',
      onuId: 565481,
      name: 'WM005327 - 500765967 - CLIENTE VIP UNO',
      statusCode: 'power_fail',
      statusLabel: 'Fallo de energía',
      sinceLabel: '32 minutos hace',
      sinceTitle: '13-Dic-2026 10:30:57',
      oltId: 208,
      oltName: 'OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)',
      board: '1',
      port: '0',
    });
    assert.equal(JSON.stringify(items).includes('TESTSN000001'), false);
    assert.equal(items[1].statusCode, 'los');
    assert.equal(items[1].oltId, 202);
    assert.equal(items[1].board, '0');
    assert.equal(items[1].port, '4');
  });

  it('parses signal variations HTML and returns empty array when stable', () => {
    assert.deepEqual(
      parseSignalVariationsHtml('<div class="pon-signal-no-variation">Las señales ópticas son estables</div>'),
      []
    );

    const html = `
      <table class="table">
        <tbody>
          <tr class="psd-row">
            <td><a href="/onu/view/778899">WM010001 - NODO TEST</a></td>
            <td>270 - OLT-HUAWEI-MARGARITA-TUBORES(Wave) <a href="/diagnostics?olt_id=270&board=0&port=9">0 / 9</a></td>
            <td>-28.50 dBm (-4.2 dB)</td>
            <td><span title="13-Dic-2026 10:00:00">10 minutos hace</span></td>
          </tr>
        </tbody>
      </table>
    `;
    const rows = parseSignalVariationsHtml(html);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], {
      key: 'onu:778899',
      onuId: 778899,
      name: 'WM010001 - NODO TEST',
      oltId: 270,
      oltName: 'OLT-HUAWEI-MARGARITA-TUBORES(Wave)',
      board: '0',
      port: '9',
      detail: '-28.50 dBm (-4.2 dB)',
      sinceLabel: '10 minutos hace',
    });

    const islandHtml = `<script type="application/json" class="pon-island" data-section="degradation">[{"olt_id":202,"board":0,"port":1,"zone_name":"Zona Deg","affected_onus":4,"since_label":"2m"}]</script>`;
    const islandRows = parseSignalVariationsHtml(islandHtml);
    assert.equal(islandRows.length, 1);
    assert.equal(islandRows[0].key, '202:0:1');
    assert.equal(islandRows[0].oltName, 'OLT-HUAWEI-CARUPANO(Wavered)');
    assert.equal(islandRows[0].detail, '4 afectadas');
  });

  it('parses disabled and offline ONU statuses in configured list rows', () => {
    const html = `
      <table><tbody>
        <tr class="valign-center">
          <td id="status_onu_2001"><i class="fa fa-ban text-purple"></i></td>
          <td class="onu-list-name-col"><span class="onu-list-name-text">WM01 - HUB-CARUPANO</span></td>
          <td>TESTSN000010</td>
          <td><div><small>202 - OLT-HUAWEI-CARUPANO(Wavered)</small></div> gpon-onu_0/2/1:1</td>
          <td id="signal_onu_2001"><div>-</div><div>-</div></td>
          <td class="auth-date"><span class="configured-date-change" data-status-change="2026-12-12 12:00:00" title="1 día hace">12-Dic</span></td>
        </tr>
        <tr class="valign-center">
          <td id="status_onu_2002"><i class="fa fa-exclamation text-muted"></i></td>
          <td class="onu-list-name-col"><span class="onu-list-name-text">WM02 - NODO-CASA-ALTA</span></td>
          <td>TESTSN000011</td>
          <td><div><small>207 - OLT-HUAWEI-MARIÑO-BLUESKY(Wave)</small></div> gpon-onu_0/3/4:2</td>
          <td id="signal_onu_2002"><div>-</div><div>-</div></td>
          <td class="auth-date"><span class="configured-date-change" data-status-change="2026-12-13 08:00:00" title="3 horas hace">13-Dic</span></td>
        </tr>
      </tbody></table>
    `;
    const hubs = parseConfiguredOnuRowsHtml(html, MONITORED_SMARTOLT_HUBS, 'hub');
    assert.equal(hubs.find((h) => h.key === 'hub-carupano').statusCode, 'disabled');

    const secs = parseConfiguredOnuRowsHtml(html, MONITORED_SMARTOLT_SECTORIALES, 'sectorial');
    assert.equal(secs.find((s) => s.key === 'nodo-casa-alta').statusCode, 'offline');
  });

  it('parses /onu/get_configured_list rows in exact target order, extracts signal/dates, and drops SNs', () => {
    const html = `
      <table>
        <tbody>
          <tr class="valign-center">
            <td id="status_onu_1001"><i class='fa fa-globe fa-md text-green'></i></td>
            <td class="onu-list-name-col">
              <span class="onu-list-vip-star"><i class="fa fa-star"></i></span>
              <span class="onu-list-name-text" data-copy="WM004565 - 500765967 - HUB VISTA HERMOSA - CORPOELEC">WM004565 - 500765967 - HUB VISTA HERMOSA - CORPOELEC</span>
            </td>
            <td>TESTSN999001</td>
            <td><div><small class="text-muted">270 - OLT-HUAWEI-MARGARITA-TUBORES(W</small></div> gpon-onu_0/9/15:1</td>
            <td id="signal_onu_1001"><div>-13.23 dBm</div><div>-14.10 dBm</div></td>
            <td class="auth-date"><span class="configured-date-change" data-status-change="2026-12-01 08:00:00" title="2 semanas hace">01-Dic</span></td>
          </tr>
          <tr class="valign-center">
            <td id="status_onu_1002"><i class='fa fa-plug' style='color:#0064C8'></i></td>
            <td class="onu-list-name-col">
              <span class="onu-list-name-text">HUB CONSULTORES, C.A</span>
            </td>
            <td>TESTSN999002</td>
            <td><div><small>202 - OLT-HUAWEI-CARUPANO(Wavered)</small></div> gpon-onu_0/1/1:2</td>
            <td id="signal_onu_1002"><div>-18.00 dBm</div><div>-19.00 dBm</div></td>
            <td class="auth-date"><span class="configured-date-change" data-status-change="2026-12-13 10:00:00" title="5 minutos hace">13-Dic</span></td>
          </tr>
          <tr class="valign-center">
            <td id="status_onu_1003"><i class='fa fa-chain-broken text-red'></i></td>
            <td class="onu-list-name-col">
              <span class="onu-list-name-text">HUB - VISTA - HERMOSA</span>
            </td>
            <td>TESTSN999003</td>
            <td><div><small>208 - OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)</small></div> gpon-onu_1/0/2:3</td>
            <td id="signal_onu_1003"><div>N/A</div><div>N/A</div></td>
            <td class="auth-date"><span class="configured-date-change" data-status-change="2026-12-13 09:30:00" title="35 minutos hace">13-Dic</span></td>
          </tr>
        </tbody>
      </table>
    `;

    const hubs = parseConfiguredOnuRowsHtml(html, MONITORED_SMARTOLT_HUBS, 'hub');
    assert.equal(hubs.length, 11);
    assert.deepEqual(
      hubs.map((h) => h.key),
      MONITORED_SMARTOLT_HUBS.map((h) => h.key)
    );

    const vistaCorpo = hubs.find((h) => h.key === 'hub-vista-hermosa-corpoelec');
    assert.deepEqual(vistaCorpo, {
      key: 'hub-vista-hermosa-corpoelec',
      kind: 'hub',
      displayName: 'HUB-VISTA-HERMOSA-CORPOELEC',
      sourceName: 'WM004565 - 500765967 - HUB VISTA HERMOSA - CORPOELEC',
      onuId: 1001,
      statusCode: 'online',
      statusLabel: 'Online',
      oltName: 'OLT-HUAWEI-MARGARITA-TUBORES(Wave)',
      ponPort: 'gpon-onu_0/9/15:1',
      signalRx1490: '-13.23 dBm',
      signalRx1310: '-14.10 dBm',
      lastStatusChange: '2026-12-01 08:00:00',
      lastStatusChangeAgo: '2 semanas hace',
      isVip: true,
    });

    const vista = hubs.find((h) => h.key === 'hub-vista-hermosa');
    assert.equal(vista.onuId, 1003);
    assert.equal(vista.statusCode, 'los');
    assert.equal(vista.isVip, false);

    const missing = hubs.find((h) => h.key === 'hub-bluesky');
    assert.deepEqual(missing, {
      key: 'hub-bluesky',
      kind: 'hub',
      displayName: 'HUB-BLUESKY',
      sourceName: '',
      onuId: null,
      statusCode: 'unknown',
      statusLabel: 'No encontrado',
      oltName: '',
      ponPort: '',
      signalRx1490: '',
      signalRx1310: '',
      lastStatusChange: '',
      lastStatusChangeAgo: '',
      isVip: false,
    });

    assert.equal(JSON.stringify(hubs).includes('TESTSN999001'), false);
    assert.equal(JSON.stringify(hubs).includes('HUB CONSULTORES'), false);
  });
});

describe('smartOlt domain - VIP deduplication & snapshot normalization', () => {
  it('removes VIP items that also appear in powerFail, offline, partialLos, fullLos, signalVariations, hubs, or sectoriales', () => {
    const vipAffected = [
      { key: 'onu:1', onuId: 1, name: 'VIP IN POWERFAIL VIPS', oltId: 202, board: '0', port: '1' },
      { key: 'onu:2', onuId: 2, name: 'VIP IN OFFLINE BY PORT', oltId: 208, board: '1', port: '2' },
      { key: 'onu:3', onuId: 3, name: 'VIP IN PARTIAL LOS', oltId: 233, board: '0', port: '3' },
      { key: 'onu:4', onuId: 4, name: 'VIP IN FULL LOS', oltId: 257, board: '0', port: '4' },
      { key: 'onu:5', onuId: 5, name: 'VIP IN SIGNAL VAR', oltId: 267, board: '0', port: '5' },
      { key: 'onu:6', onuId: 6, name: 'WM000101 - HUB-PUNTA-DE-PIEDRAS', oltId: 270, board: '0', port: '6' },
      { key: 'onu:7', onuId: 7, name: 'WM014499 - NODO ESPARTACUS', oltId: 271, board: '0', port: '7' },
      { key: 'onu:8', onuId: 8, name: 'UNIQUE VIP CLIENT', oltId: 282, board: '0', port: '8' },
    ];

    const result = deduplicateVipAffected({
      vipAffected,
      powerFail: [{ oltId: 202, board: '0', port: '9', vips: ['VIP IN POWERFAIL VIPS'] }],
      offline: [{ oltId: 208, board: '1', port: '2', vips: [] }],
      partialLos: [{ oltId: 233, board: '0', port: '3', vips: [] }],
      fullLos: [{ oltId: 257, board: '0', port: '4', vips: [] }],
      signalVariations: [{ onuId: 5, oltId: 267, board: '0', port: '9', name: 'OTHER' }],
      hubs: [{ key: 'hub-punta-de-piedras', displayName: 'HUB-PUNTA-DE-PIEDRAS', sourceName: 'WM000101 - HUB-PUNTA-DE-PIEDRAS', onuId: 6, statusCode: 'power_fail' }],
      sectoriales: [{ key: 'nodo-espartacus', displayName: 'NODO ESPARTACUS', sourceName: '', onuId: null, statusCode: 'offline' }],
    });

    assert.equal(result.hiddenVipCount, 7);
    assert.equal(result.vipAffected.length, 1);
    assert.equal(result.vipAffected[0].onuId, 8);
  });

  it('normalizes full snapshot, strips SNs/HTML, and deduplicates VIPs', () => {
    const raw = {
      olts: [{ id: 202, name: '<b>202 - OLT-HUAWEI-CARUPANO(Wavered)</b>', statusCode: 'online', totalOnus: 120 }],
      hubs: [
        {
          key: 'hub-carupano',
          displayName: 'HUB-CARUPANO',
          sourceName: 'WM01 - HUB-CARUPANO',
          onuId: 901,
          statusCode: 'power_fail',
          statusLabel: 'Power fail',
          sn: 'TESTSN123456',
        },
      ],
      sectoriales: [],
      sections: {
        vipAffected: [
          { key: 'onu:901', onuId: 901, name: 'WM01 - HUB-CARUPANO', statusCode: 'power_fail', sn: 'TESTSN123456' },
          { key: 'onu:902', onuId: 902, name: '<b>VIP SOLO</b>', statusCode: 'los', sn: 'TESTSN654321' },
        ],
        partialLos: [],
        fullLos: [],
        powerFail: [],
        offline: [],
        signalVariations: [],
      },
    };

    const normalized = normalizeSmartOltSnapshot(raw);
    assert.equal(normalized.sections.hiddenVipCount, 1);
    assert.equal(normalized.sections.vipAffected.length, 1);
    assert.equal(normalized.sections.vipAffected[0].name, 'VIP SOLO');
    assert.equal(normalized.olts[0].name, 'OLT-HUAWEI-CARUPANO(Wavered)');
    assert.equal(JSON.stringify(normalized).includes('TESTSN123456'), false);
    assert.equal(JSON.stringify(normalized).includes('<b>'), false);
  });
});

describe('smartOlt domain - ingest validation, state changes, and freshness', () => {
  it('validates ingest payload agentHealth.status and rejects html keys or XSS markup', () => {
    assert.equal(
      validateSmartOltIngestPayload({
        agentHealth: { status: 'ok' },
        snapshot: { olts: [], hubs: [], sectoriales: [], sections: {} },
      }).ok,
      true
    );
    assert.equal(
      validateSmartOltIngestPayload({ agentHealth: { status: 'circuit_open' } }).ok,
      true
    );
    assert.equal(
      validateSmartOltIngestPayload({ agentHealth: { status: 'error' } }).ok,
      true
    );

    assert.equal(
      validateSmartOltIngestPayload({ agentHealth: { status: 'bad' } }).ok,
      false
    );
    assert.equal(
      validateSmartOltIngestPayload({
        agentHealth: { status: 'ok' },
        snapshot: { html: '<div>raw</div>' },
      }).ok,
      false
    );
    assert.equal(
      validateSmartOltIngestPayload({
        agentHealth: { status: 'ok' },
        snapshot: { olts: [{ name: '<script>alert(1)</script>' }] },
      }).ok,
      false
    );
    assert.equal(
      validateSmartOltIngestPayload({
        agentHealth: { status: 'ok' },
        snapshot: { olts: [{ name: 'test onload=evil()' }] },
      }).ok,
      false
    );
  });

  it('builds state map and detects state changes across OLTs, HUBs, Sectoriales, and outage sections', () => {
    const prevSnap = {
      olts: [{ id: 202, name: 'OLT-1', statusCode: 'online', statusLabel: 'Online' }],
      hubs: [{ key: 'hub-carupano', displayName: 'HUB-CARUPANO', statusCode: 'online', statusLabel: 'Online' }],
      sectoriales: [{ key: 'nodo-riomar', displayName: 'NODO RIOMAR', statusCode: 'online', statusLabel: 'Online' }],
      sections: {
        partialLos: [],
        fullLos: [],
        powerFail: [{ key: '202:0:1', oltId: 202, board: '0', port: '1', zoneName: 'Zona A' }],
        offline: [],
        signalVariations: [],
        vipAffected: [],
      },
    };
    const prevMap = buildSmartOltStateMap(prevSnap);

    const nextSnap = {
      olts: [{ id: 202, name: 'OLT-1', statusCode: 'offline', statusLabel: 'Offline' }],
      hubs: [{ key: 'hub-carupano', displayName: 'HUB-CARUPANO', statusCode: 'unknown', statusLabel: 'No encontrado' }],
      sectoriales: [{ key: 'nodo-riomar', displayName: 'NODO RIOMAR', statusCode: 'power_fail', statusLabel: 'Power fail' }],
      sections: {
        partialLos: [],
        fullLos: [{ key: '208:1:0', oltId: 208, board: '1', port: '0', zoneName: 'Zona B' }],
        powerFail: [],
        offline: [],
        signalVariations: [],
        vipAffected: [{ key: 'onu:555', onuId: 555, name: 'VIP CLIENTE', statusCode: 'los', statusLabel: 'LOS' }],
      },
    };

    const nextMap = buildSmartOltStateMap(nextSnap, prevMap);
    assert.equal(nextMap['hub:hub-carupano'].statusCode, 'online');

    const changes = detectSmartOltStateChanges(prevMap, nextSnap);
    assert.equal(changes.some((c) => c.itemKey === 'olt:202' && c.nextStatusCode === 'offline'), true);
    assert.equal(changes.some((c) => c.itemKey === 'sectorial:nodo-riomar' && c.nextStatusCode === 'power_fail'), true);
    assert.equal(changes.some((c) => c.itemKey === 'hub:hub-carupano'), false);
    assert.equal(changes.some((c) => c.itemKey === 'power:202:0:1' && c.nextStatusCode === 'clear'), true);
    assert.equal(changes.some((c) => c.itemKey === 'los:208:1:0' && c.prevStatusCode === 'clear'), true);
    assert.equal(changes.some((c) => c.itemKey === 'vip:onu:555' && c.nextStatusCode === 'los'), true);

    const notifiable = filterNotifiableSmartOltChanges(changes);
    assert.equal(notifiable.some((c) => c.itemKey === 'olt:202'), true);
    assert.equal(notifiable.some((c) => c.itemKey === 'sectorial:nodo-riomar'), true);
    assert.equal(notifiable.some((c) => c.itemKey === 'los:208:1:0'), true);
    assert.equal(notifiable.some((c) => c.itemKey === 'power:202:0:1'), false);
    assert.equal(notifiable.some((c) => c.itemKey === 'vip:onu:555'), false);

    // Resolving a LOS outage should NOT notify
    const resolvedLos = filterNotifiableSmartOltChanges([
      {
        itemKey: 'los:208:1:0',
        kind: 'los',
        name: 'Zona B',
        prevStatusCode: 'active',
        prevStatusLabel: 'LOS Total',
        nextStatusCode: 'clear',
        nextStatusLabel: 'Resuelto',
      },
      {
        itemKey: 'partial_los:202:0:2',
        kind: 'partial_los',
        name: 'Zona A',
        prevStatusCode: 'active',
        prevStatusLabel: 'LOS Parcial',
        nextStatusCode: 'clear',
        nextStatusLabel: 'Resuelto',
      },
    ]);
    assert.equal(resolvedLos.length, 0);

    // Deterministic order-independent fingerprint
    const fp1 = buildSmartOltChangeFingerprint(notifiable);
    const fp2 = buildSmartOltChangeFingerprint([...notifiable].reverse());
    assert.match(fp1, /^[0-9a-f]{16}$/);
    assert.equal(fp1, fp2);
  });

  it('computes snapshot freshness with 180s stale boundary', () => {
    const baseMs = Date.parse('2026-12-13T12:00:00.000Z');
    assert.deepEqual(
      computeSnapshotFreshness('2026-12-13T12:00:00.000Z', baseMs + 179_000, 180_000),
      { stale: false, ageSeconds: 179 }
    );
    assert.deepEqual(
      computeSnapshotFreshness('2026-12-13T12:00:00.000Z', baseMs + 180_000, 180_000),
      { stale: true, ageSeconds: 180 }
    );
    assert.deepEqual(
      computeSnapshotFreshness('2026-12-13T12:00:00.000Z', baseMs + 245_000, 180_000),
      { stale: true, ageSeconds: 245 }
    );
    assert.deepEqual(computeSnapshotFreshness('', baseMs), { stale: true, ageSeconds: null });
    assert.deepEqual(computeSnapshotFreshness('not-a-date', baseMs), { stale: true, ageSeconds: null });
  });
});
