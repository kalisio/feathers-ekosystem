// Channel of the real-time connections of a user
export function getUserChannelName (userId) {
  return `users/${userId}`
}

// Channel of the real-time connection of a command client, eg a browser window
export function getClientChannelName (clientId) {
  return `clients/${clientId}`
}
