// Canonical EvW team branding snapshot from website constants/team-utils and team-colors.
export const TEAMS = [
  {
    "id": "t1",
    "name": "Belltown Raptors",
    "logo": "Belltown Raptors logo.png",
    "primary": "#753bbd",
    "secondary": "#ba0c2f",
    "capacity": 1
  },
  {
    "id": "t2",
    "name": "Double Trouble",
    "logo": "Double Trouble logo22.png",
    "primary": "#351b4b",
    "secondary": "#ca5517",
    "capacity": 2
  },
  {
    "id": "t3",
    "name": "Elemental Heroes",
    "logo": "Elemental Heroes Logo.png",
    "primary": "#83e1e2",
    "secondary": "#fd6e6e",
    "capacity": 1
  },
  {
    "id": "t4",
    "name": "Mt. Lebanon Cake Eaters",
    "logo": "Cake Eaters Logo Final Version (1)-transparent.png",
    "primary": "#023351",
    "secondary": "#DCAC24",
    "capacity": 2
  },
  {
    "id": "t5",
    "name": "Belleview Badgers",
    "logo": "Belleview Badgers Primary Logo-transparent.png",
    "primary": "#006747",
    "secondary": "#1E3052",
    "capacity": 1
  },
  {
    "id": "t6",
    "name": "BeerNeverBrokeMyHeart",
    "logo": "Beer Never Broke My Heart Logo.png",
    "primary": "#0E1A27",
    "secondary": "#F4E3C3",
    "capacity": 1
  },
  {
    "id": "t7",
    "name": "Detroit Dawgs",
    "logo": "Detroit Dawgs Logo.png",
    "primary": "#5a341f",
    "secondary": "#da2127",
    "capacity": 1
  },
  {
    "id": "t8",
    "name": "bop pop",
    "logo": "bop pop logo.png",
    "primary": "#fedb35",
    "secondary": "#f88618",
    "capacity": 1
  },
  {
    "id": "t9",
    "name": "Cascade Marauders",
    "logo": "Cascade Marauders Logo.png",
    "primary": "#A60F2D",
    "secondary": "#4D4D4D",
    "capacity": 1
  },
  {
    "id": "t10",
    "name": "Red Pandas",
    "logo": "Red Pandas Primary Logo (2).png",
    "primary": "#c90a00",
    "secondary": "#797574",
    "capacity": 1
  },
  {
    "id": "t11",
    "name": "The Lone Ginger",
    "logo": "Lone Ginger Logo-transparent.png",
    "primary": "#d56920",
    "secondary": "#4b775b",
    "capacity": 1
  },
  {
    "id": "t12",
    "name": "Bimg Bamg Boomg",
    "logo": "Bimg Bamg Boomg Logo .png",
    "primary": "#712D7C",
    "secondary": "#9BC46D",
    "capacity": 1
  }
];
export const teamById=id=>TEAMS.find(t=>t.id===id);
