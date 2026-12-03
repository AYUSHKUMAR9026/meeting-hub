'use client';
import { useEffect, useState } from 'react';
export default function OperationsPage() {
  const [status, setStatus] = useState<unknown>();
  const [error, setError] = useState('');
  useEffect(() => {
    const refresh = async () => {
      const response = await fetch('/v1/operations');
      if (!response.ok) {
        setError('Operator access required or service unavailable.');
        return;
      }
      setStatus(await response.json());
      setError('');
    };
    void refresh().catch(() => setError('Service unavailable.'));
    const timer = setInterval(() => {
      void refresh().catch(() => setError('Service unavailable.'));
    }, 30000);
    return () => clearInterval(timer);
  }, []);
  return (
    <main className="mx-auto max-w-3xl p-8">
      <h1 className="text-2xl font-semibold">System operations</h1>
      <p>
        Queue depths, backup status, disk space, active rooms and configured AI budgets. No meeting
        content.
      </p>
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        <pre className="overflow-auto p-4">{JSON.stringify(status, null, 2)}</pre>
      )}
    </main>
  );
}
