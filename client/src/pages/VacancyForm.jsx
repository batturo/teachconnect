import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { Alert, PageHead, useAction } from '../components/ui.jsx';
import RequirementFields, { BLANK_REQUIREMENTS, toForm } from '../components/RequirementFields.jsx';

export default function VacancyForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const form = useState(id ? null : BLANK_REQUIREMENTS);
  const [value, setValue] = form;
  const { busy, error, run } = useAction();
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    if (id) api(`/vacancies/${id}`).then((v) => setValue(toForm(v))).catch((e) => setLoadError(e.message));
  }, [id]);

  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const saved = await api(id ? `/vacancies/${id}` : '/vacancies', { method: id ? 'PUT' : 'POST', body: value });
      navigate(`/vacancies/${saved.id}`, { replace: true });
    });
  };

  if (loadError) return <Alert>{loadError}</Alert>;
  if (!value) return <p className="muted pad">Loading…</p>;

  return (
    <form onSubmit={submit} className="stack narrow">
      <PageHead title={id ? 'Edit vacancy' : 'Post a vacancy'}
        sub="Teachers who meet the requirements below will see this vacancy in their Updates and on their dashboard." />
      <RequirementFields form={form} />
      <Alert>{error}</Alert>
      <div className="actions">
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : id ? 'Save changes' : 'Post vacancy'}</button>
        <button type="button" className="btn btn-ghost" onClick={() => navigate(-1)}>Cancel</button>
      </div>
    </form>
  );
}
