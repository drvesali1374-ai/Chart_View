import { useCallback, useEffect, useState } from 'react';
import type { IngestionJob } from './types/market';
import {
  fetchDatasets,
  fetchExchanges,
  fetchJobs,
  type DatasetWithCompat,
  type ExchangeInfo,
} from './services/api';
import { TopNav, type ActiveSection } from './components/TopNav';
import { DataManagerView } from './components/DataManagerView';
import { ChartWorkspace } from './components/ChartWorkspace';

export default function App() {
  const [activeSection, setActiveSection] = useState<ActiveSection>('data');
  const [exchanges, setExchanges] = useState<ExchangeInfo[]>([]);
  const [datasets, setDatasets] = useState<DatasetWithCompat[]>([]);
  const [jobs, setJobs] = useState<IngestionJob[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string | null>(null);
  const [initialLoaded, setInitialLoaded] = useState(false);

  const refreshAll = useCallback(async () => {
    const [dsList, jobList] = await Promise.all([fetchDatasets(), fetchJobs()]);
    setDatasets(dsList);
    setJobs(jobList);
    setSelectedDatasetId((prev) => {
      if (prev && dsList.some((d) => d.id === prev)) return prev;
      return dsList[0]?.id ?? null;
    });
  }, []);

  useEffect(() => {
    Promise.all([fetchExchanges(), refreshAll()])
      .then(([exList]) => {
        setExchanges(exList);
        setInitialLoaded(true);
      })
      .catch(() => {
        setInitialLoaded(true);
      });
  }, [refreshAll]);

  // Poll while any ingestion job is active
  const hasRunningJob = jobs.some((j) => j.status === 'running' || j.status === 'queued');
  useEffect(() => {
    if (!hasRunningJob) return;
    const timer = setInterval(() => {
      void refreshAll();
    }, 900);
    return () => clearInterval(timer);
  }, [hasRunningJob, refreshAll]);

  const handleOpenInChart = (datasetId: string) => {
    setSelectedDatasetId(datasetId);
    setActiveSection('chart');
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0b0f17] text-slate-100 overflow-hidden">
      <TopNav
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        onPrimaryAction={() =>
          setActiveSection((prev) => (prev === 'data' ? 'chart' : 'data'))
        }
      />

      {!initialLoaded ? (
        <div className="flex-1 flex items-center justify-center text-sm text-slate-400">
          در حال آماده‌سازی محیط تحلیل بازار...
        </div>
      ) : activeSection === 'data' ? (
        <DataManagerView
          exchanges={exchanges}
          datasets={datasets}
          jobs={jobs}
          selectedDatasetId={selectedDatasetId}
          onSelectDataset={setSelectedDatasetId}
          onOpenInChart={handleOpenInChart}
          onRefreshAll={refreshAll}
        />
      ) : (
        <ChartWorkspace
          datasets={datasets}
          selectedDatasetId={selectedDatasetId}
          onSelectDataset={setSelectedDatasetId}
          onGoToDataManager={() => setActiveSection('data')}
        />
      )}
    </div>
  );
}
