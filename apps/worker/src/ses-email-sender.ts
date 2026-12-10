import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { EmailSender, OutgoingEmail } from './email-ports';

/** Thin SES v2 adapter. Not unit-tested: it only maps our message to the SDK call. */
export class SesEmailSender implements EmailSender {
  private readonly client: SESv2Client;
  constructor(private readonly from: string, region?: string) {
    this.client = new SESv2Client(region ? { region } : {});
  }
  async send(msg: OutgoingEmail): Promise<{ messageId: string }> {
    const out = await this.client.send(
      new SendEmailCommand({
        FromEmailAddress: this.from,
        Destination: { ToAddresses: [msg.to] },
        Content: {
          Simple: {
            Subject: { Data: msg.subject, Charset: 'UTF-8' },
            Body: { Html: { Data: msg.html, Charset: 'UTF-8' }, Text: { Data: msg.text, Charset: 'UTF-8' } },
          },
        },
      }),
    );
    if (!out.MessageId) throw new Error('SES returned no MessageId');
    return { messageId: out.MessageId };
  }
}
