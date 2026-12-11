// Role groups used by route guards. Keep in sync with client/src/App.jsx.
module.exports = {
  ADMIN_ONLY: ['admin'],
  MANAGERS: ['admin', 'staff'],
  MONITORS: ['admin', 'staff', 'invigilator'],
};
