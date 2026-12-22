/**
 * `icon.svg` sampled on a 36×36 grid: three characters per cell, a `#rgb` colour
 * or `...` for an empty one.
 */
export const LOGO_SIZE = 36

export const LOGO_ROWS = [
  '..........................................a8eb8ec8ec8ed8ee7ee7ee7d..........................................',
  '.................................89e99ea9ea8eb8ec8ec8ed8ee7ee7ee7de7de7ce7c.................................',
  '...........................79e89e89e99ea9ea8eb8ec8ec8ed8ee7ee7ee7de7de7ce7ce7be7a...........................',
  '.....................6ae69e79e89e89e99ea9ea8eb8ec8ec8ed8ee7ee7ee7de7de7ce7ce7be7ae7af79.....................',
  '..................5ae6ae6ae79e89e89e99ea9ea8eb8ec8ec8ed8ee7ee7ee7de7de7ce7ce7be7ae7af79f79..................',
  '...............5ae5ae6ae6ae79e89e89e99ea9ea8eb8ec8ec8ed8ee7ee7ee7de7de7ce7ce7be7ae7af79f79f78...............',
  '............4ae5ae5ae6ae6ae79e89e89e99ea9ea8eb8ec8ec8ed8ee7ee7ee7de7de7ce7ce7be7ae7af79f79f78f78............',
  '.........4ae4ae5ae5ae6ae6ae79e89e89e99ea9ea8e............e7ee7ee7de7de7ce7ce7be7be7af79f79f78f78f78.........',
  '.........4be5be5ae5ae6ae7ae79e89e89e99ea9ea8e............e7ee7ee7de7de7ce7ce7be7be7af7af79f79f78f78.........',
  '......5be5be5be5ae6ae6ae7ae7ae89e89e99ea9e...............e7ee7ee7de7de7ce7ce7be7be7af7af79f79f78f78f77......',
  '......5be5be5be6be6ae6ae7ae7ae89e89e99ea9e...............e7ee7ee7de7de7ce7ce7be7be7af7af79f79f79f78f78......',
  '...6be6be5be5be6be6be7ae7ae7ae89e89e99ea9e...............e7ee7ee7de7de7ce7ce7be7be7af8af8af89f89f88f88f87...',
  '...7be6be6be6be6be7be7ae7ae8ae89e99e99ea9e...............e7ee7ee7de7de7ce7ce7be7bf8af8af8af89f89f89f88f88...',
  '...7be7be6ce6be7be7be7be7ae8ae8ae99e99e..................e7ee7ee7de7de7ce7ce7be8bf8bf8af8af8af89f89f89f88...',
  '7be7be7ce7ce7ce7be7be7be8ae8ae8ae99e99e...............d8ee7ee7ee7de7de7ce7ce8bf8bf8bf8af8af9af9af99f99f98f88',
  '8be8ce7cf7cf7ce7ce7be8be8ae8ae8ae99e99e..................e7ee7ee7de7de7ce7ce8bf8bf8bf8bf9af9af9af9af99f99f98',
  '8be8ce8cf7cf8cf8ce8be8be8be8ae8ae99e99e.................................e8ce8bf8bf8bf9bf9bf9af9af9af9af99f98',
  '8ce8cf8cf8cf8cf8ce8ce8be8be8ae9ae99e.................................e8ce8ce8bf8bf9bf9bf9bf9bfaafaafaaf99f99',
  '9ce9cf8cf8cf8cf8cf8ce8be8be8ae9ae9ae.................................e8ce8ce8cf8bf9bf9bf9bfabfabfaafaafaaf99',
  '9cf9cf9cf8cf8cf9cf9cf9be9be9be9ae9ae..............................e8de8ce8ce8cf9bf9bf9bfabfabfabfabfaafaaf99',
  '9cf9cf9cf8cf9cf9cf9cf9be9be9be9ae9aea9ea9eb9eb8ec8e............e8de8de8ce8ce8cf9cf9bf9bfabfabfabfabfaafaaf99',
  '9cf9cf9cf9df9cf9cf9cf9ce9be9be9ae9aeaaea9eb9eb8e...............e8de8de8ce8cf9cf9cf9bfabfabfabfabfabfaafaaf99',
  '...9cf9cf9df9cf9cf9cf9ce9be9be9beaaeaaea9eb9eb9e............e8ee8de8de8de9cf9cf9cfacfacfabfabfabfabfaafaa...',
  '...9cf9cf9cf9cf9cf9cf9cf9ceabeabeaaeaaeaaeb9eb9e............e8ee8de8de9df9cf9cf9cfacfacfacfabfabfabfaafaa...',
  '...8cf9cf9cf9cf9cfacfacfaceabeabeabeaaebaeb9ecae.........e8ee8ee8de9de9df9cf9cfacfacfacfacfbbfabfabfaafa9...',
  '......8cf9cf9cf9cfacfacfacfaceabeabebaebaebae.........eaee9ee9ee9ee9df9df9dfacfacfacfacfbcfbbfabfabfaa......',
  '......8cf8cf9cf9cfacfacfacfaceabebbebbebaecae.........d9ee9ee9ee9ee9dfadfadfadfacfacfbcfbcfbbfabfaafaa......',
  '.........8cf9cf9cfacfacfacfbcfbcebbebbebbecbe......daeeaeeaeeaefaefadfadfadfadfacfbcfbcfbcfabfabfaa.........',
  '.........8cf8cf9cfacfacfacfbcfbcfbcebbecbecbe...dcedaeeaeeaeeaefaefaefadfadfbdfbdfbcfbcfbcfabfabfaa.........',
  '............8cf9cf9cfacfacfbcfbcfbcfccecbecbedbedbedbeebeeaefaefaefbefbdfbdfbdfbdfbcfbcfacfabfaa............',
  '...............8cf9cfacfacfbcfbcfbcfcceccecbedbedbeebeebeebefbefbefbefbdfbdfbdfbdfbcfacfabfab...............',
  '..................9ceacfacfbcfbcfbcfccfccedbedbedbeebeebeebefbefbefbefbdfbdfbdfbdfacfacfab..................',
  '.....................9ceaceacfbcfbcfcceccedbedbedbeebeebeebefbefbefbefbdfbdfadfacfacfab.....................',
  '...........................abebcebcecbecbecbedbedbeebeebeebefbefbefbefbdfadfadfac...........................',
  '.................................bbebbecbecbedbedbeebeebeebefbefbefaefadfad.................................',
  '..........................................cbedbedbedbeebeeaefaefae..........................................',
]
