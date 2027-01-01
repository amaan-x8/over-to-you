// Everything the agent may say about the made-up company. Change the business here, not in the code.
export const COMPANY = {
  name: "Northside Heating and Air",
  about: "A heating and cooling company for homes.",
  timeZone: "America/Chicago",
  greeting: "Thanks for calling Northside Heating and Air. I'm an AI assistant. What's going on?",
  facts: [
    "Hours are Monday to Friday, 8 AM to 6 PM.",
    "Services are repairs, tune-ups and new installs for furnaces, heat pumps, air conditioners and thermostats.",
    "Financing: a person goes over the options at the free estimate for a new system.",
  ],
  towns: ["Northside", "Springfield", "Oakdale", "Riverton", "Maple Grove"],
  // Each visit has a two-hour arrival window. Hours are on a 24-hour clock.
  windows: [[8, 10], [10, 12], [14, 16], [16, 18]],
  visitFee: 89,
  prices: {
    ac_repair: { label: "AC repair", from: 150 },
    furnace_repair: { label: "Furnace repair", from: 140 },
    heat_pump_repair: { label: "Heat pump repair", from: 160 },
    thermostat: { label: "Thermostat repair", from: 95 },
    tune_up: { label: "Tune-up", from: 120 },
    new_system: { label: "New system", estimate: true },
    other: { label: "Other work" },
  },
};
