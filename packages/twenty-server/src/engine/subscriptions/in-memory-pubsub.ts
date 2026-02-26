import { PubSub } from 'graphql-subscriptions';

// Singleton in-memory PubSub for local mode (no Redis required)
let instance: PubSub | null = null;

export const getInMemoryPubSub = (): PubSub => {
  if (!instance) {
    instance = new PubSub();
  }

  return instance;
};
