import { PublishCommand, SNSClient, SubscribeCommand } from '@aws-sdk/client-sns';
import type { Alternative, Assessment, State, TripRecord } from '@fog/core';

const snsEndpoint = process.env.AWS_ENDPOINT_URL?.trim();
const snsRegion = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'ap-south-1';
const snsClient = new SNSClient(snsEndpoint ? { region: snsRegion, endpoint: snsEndpoint } : { region: snsRegion });

export interface AlertNotifier {
  subscribeEmail(tripId: string, email: string): Promise<void>;
  publishAlert(
    trip: TripRecord,
    from: State | null,
    to: State,
    assessment: Assessment,
    alternatives: Alternative[],
  ): Promise<void>;
}

const STATE_LABEL: Record<State, string> = {
  SAFE: 'Safe',
  WATCH: 'Watch',
  AT_RISK: 'At risk',
  LIKELY_MISSED: 'Likely missed',
  MISSED: 'Missed',
  BROKEN: 'Broken',
  DONE: 'Connected',
};

function formatIst(epochMs: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(epochMs));
}

export function formatAlertMessage(
  trip: TripRecord,
  from: State | null,
  to: State,
  assessment: Assessment,
  alternatives: Alternative[],
): { subject: string; body: string } {
  const pct = Math.round(assessment.prob * 100);
  const subject = `Fog Mode [${STATE_LABEL[to]}]: ${trip.legA.train} → ${trip.legB.train} at ${trip.legB.station}`;

  const lines: string[] = [
    `Connection status changed${from ? ` from ${STATE_LABEL[from]}` : ''} to ${STATE_LABEL[to]} (${pct}% hold probability).`,
    `Route: Train ${trip.legA.train} → Train ${trip.legB.train} at ${trip.legB.station} (transfer buffer ${trip.transferMin} min).`,
    `Predicted arrival: ${formatIst(assessment.predictedArrival)} IST | Predicted departure: ${formatIst(assessment.predictedDeparture)} IST`,
    '',
    'Why:',
    ...assessment.reasons.map((r) => `- ${r}`),
  ];

  if (alternatives.length > 0) {
    lines.push('', 'Next services you could take:');
    for (const alt of alternatives) {
      lines.push(
        `- ${alt.label}: dep ${formatIst(alt.predictedDeparture)} IST (wait ${alt.waitMin} min, ~${Math.round(alt.prob * 100)}% catchable)`,
      );
    }
  } else if (to === 'AT_RISK' || to === 'LIKELY_MISSED' || to === 'MISSED' || to === 'BROKEN') {
    lines.push('', 'No safe alternative found in the sample timetable. Ask station staff.');
  }

  lines.push('', 'Note: Simulated feed · Sample timetable.');
  return { subject: subject.slice(0, 100), body: lines.join('\n') };
}

export class SnsAlertNotifier implements AlertNotifier {
  constructor(
    private readonly topicArn: string,
    private readonly client: Pick<SNSClient, 'send'> = snsClient,
  ) {}

  async subscribeEmail(_tripId: string, email: string): Promise<void> {
    if (!this.topicArn) return;
    const normalized = email.trim().toLowerCase();
    await this.client.send(
      new SubscribeCommand({
        TopicArn: this.topicArn,
        Protocol: 'email',
        Endpoint: normalized,
        Attributes: {
          FilterPolicy: JSON.stringify({ email: [normalized] }),
        },
      }),
    );
  }

  async publishAlert(
    trip: TripRecord,
    from: State | null,
    to: State,
    assessment: Assessment,
    alternatives: Alternative[],
  ): Promise<void> {
    if (!this.topicArn || !trip.email) return;
    const normalized = trip.email.trim().toLowerCase();
    const { subject, body } = formatAlertMessage(trip, from, to, assessment, alternatives);
    await this.client.send(
      new PublishCommand({
        TopicArn: this.topicArn,
        Subject: subject,
        Message: body,
        MessageAttributes: {
          email: {
            DataType: 'String',
            StringValue: normalized,
          },
        },
      }),
    );
  }
}

export class NoopAlertNotifier implements AlertNotifier {
  async subscribeEmail(): Promise<void> {}
  async publishAlert(): Promise<void> {}
}

let cachedNotifier: AlertNotifier | null = null;
export function getNotifier(): AlertNotifier {
  if (!cachedNotifier) {
    const topicArn = process.env.TOPIC_ARN;
    cachedNotifier = topicArn ? new SnsAlertNotifier(topicArn) : new NoopAlertNotifier();
  }
  return cachedNotifier;
}
