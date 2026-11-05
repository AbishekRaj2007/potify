/**
 * What to tell someone whose song turned out to be shared already (by the sharers count in the catalog): the catalog
 * still shows one row, and their copy makes them one more replica, which is good for availability.
 */
export function alreadySharedNote(helped: number): string {
  if (helped <= 0) return '';
  return ` ${helped} ${helped === 1 ? 'was' : 'were'} already shared by others, so you now help serve ${helped === 1 ? 'it' : 'them'}.`;
}
