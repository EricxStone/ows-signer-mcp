/** Stops setup with a message for the user. */
export class SetupError extends Error {}
export class Interrupted extends SetupError {
  constructor() {
    super("Interrupted.");
  }
}
