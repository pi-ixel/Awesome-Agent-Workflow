export type FormValue = string | number | boolean | string[];
export type FormValues = Record<string, FormValue>;
export type FormResponse =
  { action: "accept"; content: FormValues } | { action: "decline" | "cancel" };
export interface FormField {
  type: string;
  title?: string;
  description?: string;
  default?: FormValue | null;
  enum?: string[] | null;
  oneOf?: { const: string; title?: string; description?: string }[] | null;
  items?: {
    enum?: string[];
    anyOf?: { const: string; title?: string }[];
    type?: string;
  };
  minLength?: number | null;
  maxLength?: number | null;
  pattern?: string | null;
  format?: string | null;
  minimum?: number | null;
  maximum?: number | null;
  minItems?: number | null;
  maxItems?: number | null;
}
export interface ElicitationForm {
  /** Set only by the runtime, never trusted from the wire. */
  customAnswerField?: string;
  customAnswerFields?: readonly string[];
  message: string;
  sessionId?: string;
  requestId?: string | number;
  toolCallId?: string | null;
  requestedSchema: {
    title?: string;
    description?: string;
    properties: Record<string, FormField>;
    required?: string[] | null;
  };
}
