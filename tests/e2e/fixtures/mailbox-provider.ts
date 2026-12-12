import { createLocalSinkMailboxProvider } from './mailboxes/local-sink-provider.js';
import { createMailTmMailboxProvider } from './mailboxes/mailtm-provider.js';
import type { MailboxFixtureResult, MailboxProvider } from './mailbox-provider.types.js';

export type {
  MailboxFixture,
  MailboxFixtureResult,
  MailboxProvider,
  MailTmAddress,
  MailTmAttachment,
  MailTmMessage,
  MailTmMessageSummary,
  WaitForLinkOptions,
  WaitForMessageOptions,
  WaitForOtpOptions,
} from './mailbox-provider.types.js';

type ProviderSet = {
  localSink: MailboxProvider;
  mailTm: MailboxProvider;
};

const defaultProviders: ProviderSet = {
  localSink: createLocalSinkMailboxProvider(),
  mailTm: createMailTmMailboxProvider(),
};

export function createMailboxProviderSelector(providers: ProviderSet = defaultProviders) {
  return async (env: NodeJS.ProcessEnv = process.env): Promise<MailboxFixtureResult> => {
    const provider = env.E2E_REAL_EMAIL === '1' ? providers.mailTm : providers.localSink;
    return provider.createFixture();
  };
}

export async function createMailboxFixture(
  env: NodeJS.ProcessEnv = process.env
): Promise<MailboxFixtureResult> {
  return createMailboxProviderSelector()(env);
}
