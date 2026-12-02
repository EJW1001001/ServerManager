/* Shared client state. Deployment-specific values come from GET /api/services/config. */

export const state = {
  accessToken: null,
  activeTab: 'tab-resumen',
  config: { public_host: window.location.hostname, services: [] },
};

export const serverHost = () => state.config.public_host || window.location.hostname;
export const services = () => state.config.services || [];
export const findService = (id) => services().find((s) => s.id === id);
export const serviceTabId = (id) => `tab-svc-${id}`;
