import { api } from './api';

export const auditApi = {
  exportAudit: async (workspaceId: string, format: 'json' | 'csv') => {
    const payload = await api.get<{ fileName: string; contentType: string; data: string }>(
      `/workspaces/${workspaceId}/audit/export?format=${format}`,
    );
    const blob = new Blob([payload.data], { type: payload.contentType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = payload.fileName;
    a.click();
    URL.revokeObjectURL(url);
  },
};
