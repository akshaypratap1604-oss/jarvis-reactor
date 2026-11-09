export const mockDashboard = {
  systemStatus: [
    { label: 'SYSTEM', value: 'ONLINE', accent: true },
    { label: 'NETWORK', value: 'SECURE', accent: true },
    { label: 'SECURITY', value: 'ENABLED', accent: true },
    { label: 'MEMORY USAGE', value: '68%', accent: true }
  ],
  footer: {
    cpu: 'CPU: 34%',
    ram: 'RAM: 6.2GB / 16GB',
    gpu: 'GPU: NOMINAL',
    devices: '12 DEVICES SYNCED'
  },
  nextTask: {
    title: 'SCAN PERIMETER',
    description: 'AUTONOMOUS PATROL IN PROGRESS'
  },
  nodes: [
    { icon: 'check-square', label: 'Tasks', value: '7 pending' },
    { icon: 'activity', label: 'Systems', value: 'Optimal' },
    { icon: 'users', label: 'Agents', value: '7 active' },
    { icon: 'wrench', label: 'Tools', value: 'Ready' },
    { icon: 'database', label: 'Memory', value: 'Loaded' },
    { icon: 'folder', label: 'Files', value: 'Synced' }
  ]
};
