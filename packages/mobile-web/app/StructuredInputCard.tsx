"use client";

import { useState } from "react";
import type { RequestUserInputArgs, RequestUserInputField } from "../../runtime/src/ai/server/providers/shared/requestUserInputTypes";
import type { RequestUserInputFieldDraft } from "../../runtime/src/store/atoms/requestUserInputDraft";
import { draftToAnswers, fieldDraftValid, seedDraft } from "../../runtime/src/ui/AgentTranscript/components/CustomToolWidgets/requestUserInputFieldLogic";

function Choice({ selected, title, detail, onSelect }: {
  selected: boolean;
  title: string;
  detail?: string;
  onSelect: () => void;
}) {
  return (
    <button type="button" aria-pressed={selected} className={selected ? "interactive-option-selected" : undefined} onClick={onSelect}>
      <strong>{title}</strong>
      {detail ? <small>{detail}</small> : null}
    </button>
  );
}

function Field({ field, draft, onChange }: {
  field: RequestUserInputField;
  draft: RequestUserInputFieldDraft;
  onChange: (draft: RequestUserInputFieldDraft) => void;
}) {
  if (field.type === "multiSelect" && draft.type === "multiSelect") {
    const { selectedIds } = draft.state;
    return <div className="interactive-options">
      {field.items.map((item) => {
        const selected = selectedIds.includes(item.id);
        return <Choice key={item.id} selected={selected} title={item.title}
          detail={[item.subtitle, item.badge].filter(Boolean).join(" · ")}
          onSelect={() => {
            const next = selected ? selectedIds.filter((id) => id !== item.id) : [...selectedIds, item.id];
            if (next.length <= (field.maxSelected ?? field.items.length) || selected) {
              onChange({ type: "multiSelect", state: { selectedIds: next } });
            }
          }} />;
      })}
    </div>;
  }

  if (field.type === "singleSelect" && draft.type === "singleSelect") {
    return <div className="interactive-options">
      {field.options.map((option) => (
        <Choice key={option.id} selected={!draft.state.otherSelected && draft.state.selectedId === option.id}
          title={option.label} detail={option.description}
          onSelect={() => onChange({ type: "singleSelect", state: { ...draft.state, selectedId: option.id, otherSelected: false } })} />
      ))}
      {field.allowOther && <Choice selected={draft.state.otherSelected} title="Other"
        onSelect={() => onChange({ type: "singleSelect", state: { ...draft.state, otherSelected: true } })} />}
      {draft.state.otherSelected && <input aria-label="Other answer" value={draft.state.otherText}
        onChange={(event) => onChange({ type: "singleSelect", state: { ...draft.state, otherText: event.target.value } })} />}
    </div>;
  }

  if (field.type === "confirm" && draft.type === "confirm") {
    return <div className="interactive-options">
      {[true, false].map((value) => (
        <Choice key={String(value)} selected={draft.state.value === value} title={value ? "Yes" : "No"}
          onSelect={() => onChange({ type: "confirm", state: { value } })} />
      ))}
    </div>;
  }

  if (field.type === "editText" && draft.type === "editText") {
    return <textarea aria-label={field.label} rows={6} value={draft.state.text} placeholder={field.placeholder} maxLength={field.maxLength}
      onChange={(event) => onChange({ type: "editText", state: { text: event.target.value } })} />;
  }

  if (field.type === "reorder" && draft.type === "reorder") {
    const { orderedIds, removedIds } = draft.state;
    const items = new Map(field.items.map((item) => [item.id, item]));
    const move = (from: number, to: number) => {
      const next = [...orderedIds];
      const [id] = next.splice(from, 1);
      next.splice(to, 0, id);
      onChange({ type: "reorder", state: { orderedIds: next, removedIds } });
    };
    return <ol className="structured-input-order">
      {orderedIds.map((id, index) => {
        const item = items.get(id)!;
        return <li key={item.id}>
          <strong>{item.title}</strong>
          {item.subtitle && <p className="interactive-detail">{item.subtitle}</p>}
          <div className="interactive-actions">
            <button type="button" aria-label={`Move ${item.title} up`} disabled={index === 0} onClick={() => move(index, index - 1)}>Up</button>
            <button type="button" aria-label={`Move ${item.title} down`} disabled={index === orderedIds.length - 1} onClick={() => move(index, index + 1)}>Down</button>
            {item.removable && <button type="button" className="interactive-reject" aria-label={`Remove ${item.title}`}
              disabled={orderedIds.length <= (field.minItems ?? 0)}
              onClick={() => onChange({ type: "reorder", state: { orderedIds: orderedIds.filter((value) => value !== id), removedIds: [...removedIds, id] } })}
            >Remove</button>}
          </div>
        </li>;
      })}
    </ol>;
  }

  return null;
}

export default function StructuredInputCard({ form, busy, error, onRespond }: {
  form: RequestUserInputArgs;
  busy: boolean;
  error: string;
  onRespond: (response: Record<string, unknown>) => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => seedDraft(form));
  const canSubmit = form.fields.every((field) => fieldDraftValid(field, draft.fields[field.id]));
  return (
    <section className="interactive-card structured-input-card">
      <div className="interactive-kicker">Waiting for your input</div>
      <h3>{form.title || "Agent form"}</h3>
      {form.intro && <p className="interactive-detail">{form.intro}</p>}
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!busy && canSubmit) void onRespond({ answers: draftToAnswers(form, draft) });
      }}>
        {form.fields.map((field) => (
          <fieldset key={field.id} disabled={busy}>
            <legend>{field.label}</legend>
            {field.description && <p className="interactive-detail">{field.description}</p>}
            <Field field={field} draft={draft.fields[field.id]} onChange={(next) => {
              setDraft((current) => ({ ...current, fields: { ...current.fields, [field.id]: next } }));
            }} />
          </fieldset>
        ))}
        <div className="interactive-actions">
          <button type="submit" disabled={busy || !canSubmit}>{busy ? "Sending…" : form.submitLabel || "Submit"}</button>
          <button type="button" className="interactive-reject" disabled={busy} onClick={() => void onRespond({ cancelled: true })}>
            {form.cancelLabel || "Cancel"}
          </button>
        </div>
        {error && <p className="interactive-response-error" role="alert">{error}</p>}
      </form>
    </section>
  );
}
