export const APP_VERSION = '79';
export const STORAGE_KEY = 'nocMovil';
export const DB_SCHEMA_ID = 'mysql_registros_noc_v1';
export const DEFAULT_API_BASE = 'api';

export const AUTH_SESSION_TTL_MS = 6 * 60 * 60 * 1000;
export const AUTH_STORAGE_KEY = `${STORAGE_KEY}_auth_session`;
export const TECNICO_AUTH_STORAGE_KEY = `${STORAGE_KEY}_tecnico_session`;
export const TECNICO_POLL_INTERVAL_MS = 60000;
export const AUTH_ROLES = Object.freeze({
  SUPERADMIN: 'superadmin',
  ADMIN: 'admin',
  ANALISTA: 'analista',
  TECNICO: 'tecnico',
});
export const ROLE_ALLOWED_PAGES = Object.freeze({
  [AUTH_ROLES.SUPERADMIN]: Object.freeze([
    'live',
    'noc',
    'adminolt',
    'smartolt',
    'ticket',
    'remitidos',
    'cierre',
    'ordenesSae',
    'export',
    'gestion',
  ]),
  [AUTH_ROLES.ADMIN]: Object.freeze([
    'live',
    'noc',
    'adminolt',
    'smartolt',
    'ticket',
    'remitidos',
    'cierre',
    'ordenesSae',
    'export',
    'gestion',
  ]),
  [AUTH_ROLES.ANALISTA]: Object.freeze([
    'live',
    'noc',
    'adminolt',
    'smartolt',
    'ticket',
    'remitidos',
    'cierre',
  ]),
  [AUTH_ROLES.TECNICO]: Object.freeze([]),
});

export const POLL_INTERVAL_MS = 300000;
export const NOC_POLL_INTERVAL_MS = 60000;
export const ADMINOLT_POLL_INTERVAL_MS = 60000;
export const SMARTOLT_POLL_INTERVAL_MS = 60000;
export const REMITIDOS_NOTIF_POLL_INTERVAL_MS = 30000;
export const GESTION_CACHE_TTL_MS = 60000;
export const NOC_NOTIFICATION_SOUND_URL = 'audio/noc-notification.mp3';
export const INITIAL_CLOSED_GROUPS = 4;
export const CLOSED_GROUPS_STEP = 6;
export const NEW_CARD_HIGHLIGHT_MS = 15000;

export const OLT_GROUPS = {
  HUBS: [
    'HUB-PUNTA-DE-PIEDRAS',
    'HUB-VISTA-HERMOSA-CORPOELEC',
    'HUB-CARUPANO',
    'HUB-PUNTA-DE-PIEDRA-CORPOELEC',
    'HUB-VILLA-ROSA-CORPOELEC',
    'HUB-CARUPANO-CORPOELEC',
    'HUB-VILLA-ROSA',
    'HUB-ATAMO-CORPOELEC',
    'HUB-ATAMO-ARISMENDI',
    '5261-HUB-VISTA-HERMOSA',
    'HUB-BLUESKY',
  ],
  'OLT HUAWEI': [
    '202 - OLT-HUAWEI-CARUPANO(Wavered)',
    '207 - OLT-HUAWEI-MARIÑO-BLUESKY(Wave)',
    '208 - OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)',
    '233 - OLT-HUAWEI-MGTA-ARISMENDI(Wave)',
    '257 - OLT-HUAWEI-GARCIA-VILLAROSA(Wave)',
    '267 - OLT-HUAWEI-MARIÑO-BLUESKY-II(Wave)',
    '270 - OLT-HUAWEI-MARGARITA-TUBORES(W',
    '271 - OLT-HUAWEI-CARUPANO-II Wave',
  ],
  'OLT ZONAS': [
    'OLT3-N4BDR-ZONA3',
    'OLT4-Z2-VENETUR',
    'OLT6-ZONA1',
    'OLT1-N5BDPZ-ZONA3',
    'OLT2-N5BDPZ-ZONA3',
    'OLT1-R3-ZONA1',
    'OLT2-R3-ZONA1',
    'OLT5-N4BDR-ZONA3',
    'OLT2-R2-ZONA1-MGTA',
    'OLT1-N9-R1-ZONA3-MGTA',
    'OLT4-N4BDR-ZONA3',
  ],
  'HUB VSOL': [
    'Hub VSol - Boca del Rio',
    'Hub VSol - Boca de Pozo',
    'Hub VSol - La Isleta',
  ],
  'SERVICIOS DE ANTENA': [
    'Nodo Villamar',
    'Nodo Spartasuits',
    'Nodo Riomar',
    'Nodo Espartacus',
    'Nodo Casa Alta',
    'Nodo Genoves',
    'Nodo Pinamar',
    'Nodo Garden',
    'Nodo La sierra',
    'Nodo Las Guevaras',
    'Nodo Venetur',
    'Nodo Las Olas',
    'Nodo Lomas del Encanto',
    'Nodo Alaqua',
  ],
};
