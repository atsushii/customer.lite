// SPDX-License-Identifier: AGPL-3.0-only
// A stub of the Cloudflare Email Service `send_email` binding: it records what
// it receives and answers as the arranged behaviour says.

export type SendEmailBehaviour = (builder: EmailMessageBuilder) => Promise<EmailSendResult>;

/** An error as the binding throws it: a standard Error with a `code`. */
export function bindingError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

export function stubSendEmail(initial: SendEmailBehaviour) {
  let next = initial;
  const received: EmailMessageBuilder[] = [];
  const binding = {
    send(message: EmailMessage | EmailMessageBuilder) {
      const builder = message as EmailMessageBuilder;
      received.push(builder);
      return next(builder);
    },
  } as SendEmail;
  return {
    binding,
    received,
    arrange(behaviour: SendEmailBehaviour) {
      next = behaviour;
    },
  };
}
