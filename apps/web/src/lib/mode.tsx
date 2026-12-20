import * as React from 'react';
import type { DataSource } from '@fog/core';

interface ModeContextValue {
  dataSource: DataSource;
  setDataSource: (mode: DataSource) => void;
}

const ModeContext = React.createContext<ModeContextValue | null>(null);

export function ModeProvider({ children }: { children: React.ReactNode }) {
  const [dataSource, setDataSource] = React.useState<DataSource>('sim');
  const value = React.useMemo(() => ({ dataSource, setDataSource }), [dataSource]);
  return <ModeContext.Provider value={value}>{children}</ModeContext.Provider>;
}

export function useMode(): ModeContextValue {
  const ctx = React.useContext(ModeContext);
  if (!ctx) {
    throw new Error('useMode must be used inside ModeProvider');
  }
  return ctx;
}
