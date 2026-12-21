import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getNocSnapshot,
  initNocView,
  loadNocOrders,
  resetNocViewState,
} from '../js/ui/nocView.js';
import {
  getAdminOltSnapshot,
  initAdminOltView,
  loadAdminOltStatus,
  resetAdminOltViewState,
} from '../js/ui/adminOltView.js';
import {
  getSmartOltSnapshot,
  initSmartOltView,
  refreshSmartOltView,
  resetSmartOltViewState,
} from '../js/ui/smartOltView.js';
import {
  renderOverviewView,
  resetOverviewViewState,
} from '../js/ui/overviewView.js';

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    toggle: (name, force) => {
      if (force === undefined) {
        if (set.has(name)) {
          set.delete(name);
          return false;
        }
        set.add(name);
        return true;
      }
      if (force) set.add(name);
      else set.delete(name);
      return Boolean(force);
    },
    contains: (name) => set.has(name),
  };
}

function createEl(id = '') {
  let _className = '';
  return {
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    disabled: false,
    dataset: {},
    style: {},
    children: [],
    classList: createClassList(),
    set className(val) {
      _className = String(val || '');
      this.classList = createClassList(_className.split(/\s+/).filter(Boolean));
    },
    get className() {
      return _className;
    },
    appendChild(child) {
      this.children.push(child);
    },
    addEventListener() {},
    setAttribute() {},
    closest() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
  };
}

function createDom() {
  const ids = [
    'nocSyncInfo',
    'nocBanner',
    'nocList',
    'nocSubtitle',
    'nocKpiGrid',
    'nocFranq',
    'nocTipo',
    'nocSearch',
    'btnNocRefresh',
    'adminOltSyncInfo',
    'adminOltBanner',
    'adminOltHubList',
    'adminOltHubSubtitle',
    'adminOltTable',
    'adminOltSubtitle',
    'adminOltKpiGrid',
    'adminOltSearch',
    'btnAdminOltRefresh',
    'smartoltAgentBadge',
    'smartoltUpdatedAt',
    'smartoltBanner',
    'smartoltKpis',
    'smartoltOltsList',
    'smartoltOltsSubtitle',
    'smartoltHubsList',
    'smartoltHubsSubtitle',
    'smartoltSectorialesList',
    'smartoltSectorialesSubtitle',
    'btnSmartoltRefresh',
    'overviewHealthBadge',
    'overviewSyncInfo',
    'overviewKpiGrid',
    'overviewSaeSubtitle',
    'overviewSaeMetrics',
    'overviewSaeList',
    'overviewAdminOltSubtitle',
    'overviewAdminOltMetrics',
    'overviewAdminOltList',
    'overviewSmartOltSubtitle',
    'overviewSmartOltMetrics',
    'overviewSmartOltList',
    'overviewReportsSubtitle',
    'overviewReportsMetrics',
    'overviewReportsList',
    'toast',
  ];
  const map = new Map(ids.map((id) => [id, createEl(id)]));
  return {
    getElementById: (id) => map.get(id) ?? null,
    createElement: (tag) => createEl(tag),
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener() {},
  };
}

const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
let dom = createDom();
Object.defineProperty(globalThis, 'document', { configurable: true, value: dom });

after(() => {
  if (origDoc) Object.defineProperty(globalThis, 'document', origDoc);
  else delete globalThis.document;
});

describe('monitoring views paused state UI', () => {
  beforeEach(() => {
    dom = createDom();
    Object.defineProperty(globalThis, 'document', { configurable: true, value: dom });
    resetNocViewState();
    resetAdminOltViewState();
    resetSmartOltViewState();
    resetOverviewViewState();
  });

  it('renders clean paused notices without sound/push alerts when disabled and recovers when re-enabled', async () => {
    let soundCalls = 0;
    let pushCalls = 0;
    let saeDisabled = true;
    let adminDisabled = true;
    let smartDisabled = true;

    initNocView({
      playSoundImpl: () => {
        soundCalls += 1;
      },
      notifyOrdersPushImpl: () => {
        pushCalls += 1;
      },
      fetchOrdersImpl: async () =>
        saeDisabled
          ? { disabled: true, disabledBy: 'Superadmin', disabledAt: '2026-12-21 10:00:00', data: [] }
          : {
              disabled: false,
              data: [
                {
                  idOrden: '1',
                  nroOrden: 'ORD-1',
                  tipoOrden: 'FALLA',
                  grupoTrabajo: 'Revisiones NOC',
                  statusOrden: 'PENDIENTE',
                  sla: 'ok',
                  slaLabel: 'Con tiempo',
                  tiempoTranscurrido: 5,
                },
              ],
              fetchedAt: '2026-12-21T14:00:00.000Z',
            },
    });

    initAdminOltView({
      playSoundImpl: () => {
        soundCalls += 1;
      },
      notifyChangesPushImpl: () => {
        pushCalls += 1;
      },
      fetchStatusImpl: async () =>
        adminDisabled
          ? { disabled: true, disabledBy: 'Superadmin', disabledAt: '2026-12-21 10:00:00', olts: [], hubOnus: [] }
          : {
              disabled: false,
              olts: [{ key: 'olt1', name: 'OLT-1', statusCode: 'online', statusLabel: 'Online', totalOnus: 10 }],
              hubOnus: [],
              fetchedAt: '2026-12-21T14:00:00.000Z',
            },
    });

    initSmartOltView({
      playSoundImpl: () => {
        soundCalls += 1;
      },
      notifyChangesPushImpl: () => {
        pushCalls += 1;
      },
      fetchStatusImpl: async () =>
        smartDisabled
          ? {
              disabled: true,
              disabledBy: 'Superadmin',
              disabledAt: '2026-12-21 10:00:00',
              hasData: false,
              stale: false,
              agentHealth: { status: 'disabled' },
              data: null,
            }
          : {
              disabled: false,
              hasData: true,
              stale: false,
              agentHealth: { status: 'ok' },
              data: {
                olts: [{ key: 's1', name: 'SMART-1', statusCode: 'online', statusLabel: 'Online', totalOnus: 20 }],
                hubs: [],
                sectoriales: [],
                sections: {},
              },
              collectedAt: '2026-12-21T14:00:00.000Z',
            },
    });

    await loadNocOrders({ manual: false });
    await loadAdminOltStatus({ manual: false });
    await refreshSmartOltView({ manual: false });
    renderOverviewView();

    assert.equal(getNocSnapshot().disabled, true);
    assert.equal(getAdminOltSnapshot().disabled, true);
    assert.equal(getSmartOltSnapshot().disabled, true);
    assert.equal(soundCalls, 0);
    assert.equal(pushCalls, 0);

    assert.match(dom.getElementById('nocSyncInfo').textContent, /desactivado temporalmente/i);
    assert.match(dom.getElementById('nocList').innerHTML, /integration-paused-notice/);
    assert.match(dom.getElementById('adminOltSyncInfo').textContent, /desactivado temporalmente/i);
    assert.match(dom.getElementById('adminOltTable').innerHTML, /integration-paused-notice/);
    assert.match(dom.getElementById('smartoltAgentBadge').textContent, /Desactivado temporalmente/i);
    assert.match(dom.getElementById('smartoltBanner').innerHTML, /desactivado temporalmente/i);

    // Overview does not show "Requiere atención" or retry buttons
    assert.equal(dom.getElementById('overviewHealthBadge').textContent, 'Operación estable');
    assert.match(dom.getElementById('overviewKpiGrid').innerHTML, /Pausado/);
    assert.match(dom.getElementById('overviewSaeSubtitle').textContent, /Desactivado temporalmente/);
    assert.match(dom.getElementById('overviewAdminOltSubtitle').textContent, /Desactivado temporalmente/);
    assert.match(dom.getElementById('overviewSmartOltSubtitle').textContent, /Desactivado temporalmente/);
    assert.doesNotMatch(dom.getElementById('overviewSaeList').innerHTML, /overview-retry-noc/);
    assert.doesNotMatch(dom.getElementById('overviewAdminOltList').innerHTML, /overview-retry-adminolt/);
    assert.doesNotMatch(dom.getElementById('overviewSmartOltList').innerHTML, /overview-retry-smartolt/);

    // Re-enable all and confirm recovery
    saeDisabled = false;
    adminDisabled = false;
    smartDisabled = false;
    await loadNocOrders({ manual: false });
    await loadAdminOltStatus({ manual: false });
    await refreshSmartOltView({ manual: false });
    renderOverviewView();

    assert.equal(getNocSnapshot().disabled, false);
    assert.equal(getAdminOltSnapshot().disabled, false);
    assert.equal(getSmartOltSnapshot().disabled, false);
    assert.equal(getNocSnapshot().orders.length, 1);
    assert.equal(getAdminOltSnapshot().olts.length, 1);
    assert.equal(getSmartOltSnapshot().hasData, true);
  });
});
