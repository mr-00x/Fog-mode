export const FOG_TABLE_SCHEMA = {
  defaultTableName: 'FogTable',
  defaultTopicName: 'fog-mode-alerts',
  defaultRuleName: 'fog-checker-every-minute',
  pk: 'pk',
  sk: 'sk',
  gsi1Name: 'GSI1',
  gsi1pk: 'gsi1pk',
  gsi1sk: 'gsi1sk',
  ttlAttr: 'ttl',
} as const;
