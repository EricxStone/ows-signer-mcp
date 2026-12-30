export interface DialogText {
  title: string;
  body: string;
}
export type Approval = "approved" | "denied" | "timeout" | "error";
export interface Approver {
  ask(text: DialogText): Promise<Approval>;
  /** Closes any open dialog. */
  dispose(): void;
}
