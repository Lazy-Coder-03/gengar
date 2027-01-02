import type { Pool } from 'pg';
import { inTransaction } from './database.ts';
import { isPushEndpoint, type PushMode } from './push-endpoint.ts';
import { isUsableDevice } from './push-message.ts';
import type { PushDevice } from './push-sender.ts';
import type { QuietHours } from './quiet-hours.ts';
import { TIME_OF_DAY } from './reminders.ts';

const DEVICES_LIMIT = 10;

export type PushSettings = {
  /** What a browser needs to make a device. */
  publicKey: string;
  hideWords: boolean;
  devicesOn: number;
  /** When no loop sends a notification, on every day alike. Null for none. */
  quietHours: QuietHours | null;
};

export type DeviceRefusal = { refused: 'wrong_field' | 'not_possible'; sentence: string };

export type PushDevices = {
  settings(): Promise<PushSettings>;
  /** Also takes the new keys of a device that is on. */
  turnOn(device: PushDevice): Promise<DeviceRefusal | undefined>;
  turnOff(endpoint: string): Promise<void>;
  /** The others stay off until each is turned on again as a new device. */
  turnOffOthers(endpoint: string): Promise<void>;
  turnOffAll(): Promise<void>;
  setHideWords(hideWords: boolean): Promise<void>;
  /** Null turns them off. */
  setQuietHours(quietHours: QuietHours | null): Promise<DeviceRefusal | undefined>;
  listOn(): Promise<PushDevice[]>;
  /** For one that takes no more messages at this address. */
  stop(endpoint: string): Promise<void>;
};

/** The one row of the settings must be there, which `createPushKey` makes. */
export function createPushDevices({
  pool,
  mode,
  now,
}: {
  pool: Pool;
  mode: PushMode;
  now: () => Date;
}): PushDevices {
  return {
    async settings() {
      const { rows } = await pool.query<PushSettings>(
        `select public_key as "publicKey", hide_words as "hideWords",
           (select count(*)::int from push_devices where stopped_at is null) as "devicesOn",
           case when quiet_from is not null then json_build_object(
             'from', to_char(quiet_from, 'HH24:MI'), 'to', to_char(quiet_to, 'HH24:MI')
           ) end as "quietHours"
         from push_settings`,
      );
      if (rows[0] === undefined) throw new Error('The push key is not stored');
      return rows[0];
    },

    async turnOn(device) {
      const { endpoint, p256dh, auth } = device;
      if (!isPushEndpoint(endpoint, mode)) {
        return {
          refused: 'wrong_field',
          sentence: 'Not turned on: the address of this device is not one of a push service.',
        };
      }
      if (!isUsableDevice(device)) {
        return {
          refused: 'wrong_field',
          sentence: 'Not turned on: the keys of this device are not usable.',
        };
      }
      return inTransaction(pool, async (client) => {
        // One at a time, so that two at once never pass the limit.
        await client.query('select from push_settings for update');
        const { rows } = await client.query<{ isStopped: boolean }>(
          'select stopped_at is not null as "isStopped" from push_devices where endpoint = $1',
          [endpoint],
        );
        if (rows[0]?.isStopped) return notPossible('Not turned on: this device was turned off.');
        if (rows[0]) {
          await client.query('update push_devices set p256dh = $2, auth = $3 where endpoint = $1', [
            endpoint,
            p256dh,
            auth,
          ]);
          return undefined;
        }

        const { rowCount } = await client.query(
          `insert into push_devices (endpoint, p256dh, auth, made_at)
           select $1, $2, $3, $4
           where (select count(*) from push_devices where stopped_at is null) < ${DEVICES_LIMIT}`,
          [endpoint, p256dh, auth, now()],
        );
        if (rowCount === 1) return undefined;
        return notPossible(
          `Not turned on: ${DEVICES_LIMIT} devices get notifications already. Turn one off first.`,
        );
      });
    },

    async turnOff(endpoint) {
      // The row of a stopped device stays, since without it the device could turn itself on again.
      await pool.query('delete from push_devices where endpoint = $1 and stopped_at is null', [
        endpoint,
      ]);
    },

    async turnOffOthers(endpoint) {
      await pool.query(
        'update push_devices set stopped_at = $2 where endpoint <> $1 and stopped_at is null',
        [endpoint, now()],
      );
    },

    async turnOffAll() {
      await pool.query('update push_devices set stopped_at = $1 where stopped_at is null', [now()]);
    },

    async setHideWords(hideWords) {
      await pool.query('update push_settings set hide_words = $1', [hideWords]);
    },

    async setQuietHours(quietHours) {
      const sentence = quietHours === null ? undefined : whyWrongQuietHours(quietHours);
      if (sentence !== undefined) return { refused: 'wrong_field', sentence };
      await pool.query('update push_settings set quiet_from = $1, quiet_to = $2', [
        quietHours?.from,
        quietHours?.to,
      ]);
      return undefined;
    },

    async listOn() {
      const { rows } = await pool.query<PushDevice>(
        'select endpoint, p256dh, auth from push_devices where stopped_at is null order by id',
      );
      return rows;
    },

    async stop(endpoint) {
      await pool.query(
        'update push_devices set stopped_at = $2 where endpoint = $1 and stopped_at is null',
        [endpoint, now()],
      );
    },
  };
}

function whyWrongQuietHours({ from, to }: QuietHours): string | undefined {
  if (!TIME_OF_DAY.test(from) || !TIME_OF_DAY.test(to)) {
    return 'This time does not exist. A time is written as 09:00.';
  }
  return from === to ? 'From and To are the same. Turn quiet hours off instead.' : undefined;
}

function notPossible(sentence: string): DeviceRefusal {
  return { refused: 'not_possible', sentence };
}
