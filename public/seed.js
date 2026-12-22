// Initial data imported from Trip_26.xlsx.
const MEMBERS = [
  'Thulasiyan', 'Abinesh', 'Jayabawan', 'Thanoraj', 'Prannavi',
  'Saranga', 'Thushitharan', 'Krishnakanth', 'Thushak', 'Jalini',
];

const contributionOrder = [
  'Krishnakanth', 'Thushitharan', 'Thanoraj', 'Prannavi', 'Jalini',
  'Thulasiyan', 'Abinesh', 'Saranga', 'Jayabawan', 'Thushak',
];

const stays = [
  ['Phi Phi', 69212.29],
  ['Phuket', 73459.16],
  ['Koh Lipe', 66942.13],
  ['Bankok 2 days', 94054.9],
  ['Lankawi', 53043.49],
  ['Penang', 29599.83],
];

let n = 0;
const id = () => `seed${++n}`;

export const SEED = {
  tripName: "Trip '26",
  members: MEMBERS,
  currencies: [
    { code: 'USD', strength: 1 },
    { code: 'SGD', strength: 2 },
    { code: 'MYR', strength: 3 },
    { code: 'THB', strength: 4 },
    { code: 'LKR', strength: 5 },
  ],
  categories: ['Stay', 'Food', 'Transport', 'Activities', 'Shopping', 'Other'],
  contributions: contributionOrder.map((member) => ({
    id: id(), date: '2026-11-18', member, amount: 60000, currency: 'LKR', note: '',
  })),
  exchanges: [],
  expenses: stays.map(([description, amount]) => ({
    id: id(), date: '2026-11-18', description, category: 'Stay', amount,
    currency: 'LKR', paidFrom: 'Common Pool', split: [],
  })),
  payouts: [],
  audit: [],
};
