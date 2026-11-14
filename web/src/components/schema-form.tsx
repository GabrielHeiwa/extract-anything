"use client";
import Form from "@rjsf/core";
import type { RJSFSchema } from "@rjsf/utils";
import validator from "@rjsf/validator-ajv8";
import { Component, type ReactNode } from "react";

class Boundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(err: Error) {
    return { error: err.message };
  }
  componentDidUpdate(prev: { children: ReactNode }) {
    if (prev.children !== this.props.children && this.state.error) this.setState({ error: null });
  }
  render() {
    if (this.state.error) return <p className="text-sm text-red-600">Não foi possível montar o formulário: {this.state.error}</p>;
    return this.props.children;
  }
}

/** Formulário gerado a partir do JSON Schema do questionário (react-jsonschema-form). */
export function SchemaForm({
  schema,
  formData,
  onChange,
  onSubmit,
  readOnly,
  submitLabel,
}: {
  schema: Record<string, unknown>;
  formData?: Record<string, unknown>;
  onChange?: (data: Record<string, unknown>) => void;
  onSubmit?: (data: Record<string, unknown>) => void;
  readOnly?: boolean;
  submitLabel?: string;
}) {
  return (
    <Boundary>
      <div className="rjsf">
        <Form
          schema={schema as RJSFSchema}
          formData={formData}
          validator={validator}
          readonly={readOnly}
          liveValidate={false}
          showErrorList={false}
          omitExtraData
          onChange={(e) => onChange?.(e.formData)}
          onSubmit={(e) => onSubmit?.(e.formData)}
          uiSchema={{ "ui:submitButtonOptions": { norender: !onSubmit, submitText: submitLabel ?? "Salvar" } }}
        />
      </div>
    </Boundary>
  );
}
