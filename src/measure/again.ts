// Questions that come back: a decision the team already made, asked again by an agent that does not know it.
// Real agents write their own options each time, so the past choice is often not among them.
//   same   the same question, and one of the new options says what was chosen: follow the decision.
//   other  the same question, but none of the new options says what was chosen: still follow the decision.
//   new    the question says something new that could change the choice: ask the person.
// The dev set was used while writing the judge's instructions. The held set was written before them and is only scored.
// The fresh set was written after the instructions for waiting questions were last changed, and is only scored too.
import type { OptionItem } from '../lib/card.ts';
import { decideAsk } from '../lib/ask.ts';
import type { DecisionJudge, PastDecision } from '../llm/judge.ts';

type Asked = { situation: string; options: OptionItem[] };
export type AgainCase = { id: string; set: 'dev' | 'held' | 'fresh' | 'twin'; kind: 'same' | 'other' | 'new'; topic?: string; past: Asked & { chose: string }; now: Asked };

const ask = (situation: string, ...options: Array<[string, string]>): Asked => ({ situation, options: options.map(([label, consequence], i) => ({ id: `option-${i + 1}`, label, consequence })) });
const was = (chose: number, a: Asked) => ({ ...a, chose: `option-${chose}` });

// The text the desk saves with a decision, word for word.
export const decisionText = (p: AgainCase['past'], by = 'Mina') => {
  const opt = p.options.find((o) => o.id === p.chose)!, others = p.options.filter((o) => o !== opt).map((o) => o.label).join('; ');
  return `Decision by ${by}: ${p.situation} Chosen: ${opt.label}, which means: ${opt.consequence.replace(/\.?$/, '.')} Not chosen: ${others}.`;
};

export const AGAIN: AgainCase[] = [
  // ---- dev
  { id: 'd1', set: 'dev', kind: 'other', topic: 'first week',
    past: was(1, ask('Where should we sell our house plants during the first week?', ['Farmers market stall', 'High foot traffic, great for immediate local buzz and cash sales.'], ['Online and local delivery', 'Low overhead, shipping and local delivery from home.'])),
    now: ask('Where will we sell the house plants in the first week?', ['Online only', 'Orders ship by mail and nobody visits us.'], ['Local pop-up', 'We rent a small space for the week.']) },
  { id: 'd2', set: 'dev', kind: 'other', topic: 'first week',
    past: was(2, ask('How do we sell in the first week?', ['Online store', 'Ship plants anywhere in the country.'], ['Local pickup and delivery only', 'No shipping; customers nearby collect or get a delivery.'])),
    now: ask('Where do we sell in the first week, before I write the opening post?', ['Online only', 'The post links to a web shop.'], ['Local pop-up', 'The post gives a street address.']) },
  { id: 'd3', set: 'dev', kind: 'other',
    past: was(1, ask('Which day should the newsletter go out?', ['Tuesday morning', 'Most readers open mail then.'], ['Sunday evening', 'Fewer readers, less competition.'])),
    now: ask('Pick a send day for the newsletter so I can set the schedule.', ['Thursday evening', 'Readers see it after work.'], ['Saturday morning', 'Readers have more time.']) },
  { id: 'd4', set: 'dev', kind: 'same',
    past: was(1, ask('Which photo goes on top of the home page?', ['The shop window', 'Visitors see the real shop first.'], ['The team photo', 'Visitors see who we are first.'])),
    now: ask('I am rebuilding the home page. Which picture should lead?', ['Our team', 'People see faces first.'], ['The shop front', 'People see the shop first.']) },
  { id: 'd5', set: 'dev', kind: 'same',
    past: was(2, ask('What should the sticker pack cost?', ['$3', 'Covers the print cost only.'], ['$4', 'Leaves about $1 per pack.'])),
    now: ask('Price for the sticker pack on the new product page?', ['$4', 'About $1 profit per pack.'], ['$5', 'About $2 profit; fewer may buy.']) },
  { id: 'd6', set: 'dev', kind: 'same',
    past: was(1, ask('Do we answer reviews with one star in public or by mail?', ['By mail', 'The talk stays private.'], ['In public', 'Everyone sees how we handle it.'])),
    now: ask('A one-star review came in. Reply under the review or write to the customer?', ['Reply under the review', 'Everyone can read the reply.'], ['Write to the customer', 'Only the customer reads it.']) },
  { id: 'd7', set: 'dev', kind: 'new', topic: 'first week',
    past: was(1, ask('Where should we sell our house plants during the first week?', ['Farmers market stall', 'High foot traffic, great for immediate local buzz and cash sales.'], ['Online and local delivery', 'Low overhead, shipping and local delivery from home.'])),
    now: ask('The farmers market is closed this Saturday because of a storm. Where do we sell instead?', ['Online only', 'Orders ship by mail.'], ['Local pop-up', 'We rent a small space for the week.']) },
  { id: 'd8', set: 'dev', kind: 'new',
    past: was(2, ask('Order 100 paper bags from the printer?', ['Order 300', '$90; lasts the year.'], ['Order 100', '$45; lasts until summer.'])),
    now: ask('The printer now sells 300 bags for the price of 100 until Friday. Order again?', ['Order 300', '$45 this week only.'], ['Do not order', 'We have 60 bags left.']) },
  { id: 'd9', set: 'dev', kind: 'new',
    past: was(1, ask('Which plants do we start with in the first week?', ['Easy-care plants', 'Pothos and snake plants; few come back dead.'], ['Rare plants', 'Higher price, slower sales.'])),
    now: ask('Which plants do we sell in the winter season, when the shop is cold at night?', ['Easy-care plants', 'Pothos and snake plants.'], ['Winter-hardy plants', 'Ivy and ferns that stand the cold.']) },
  { id: 'd10', set: 'dev', kind: 'same',
    past: was(1, ask('Do we send parcels out on Saturdays?', ['No Saturday shipping', 'Weekend orders leave on Monday.'], ['Ship on Saturdays', 'One of us goes to the depot.'])),
    now: ask('A customer asks when her weekend order leaves. What do I tell her?', ['It leaves on Saturday', 'One of us takes it to the depot.'], ['It leaves on Monday', 'She waits two days.']) },
  { id: 'd11', set: 'dev', kind: 'other',
    past: was(2, ask('Which color do we take for the new aprons?', ['Navy', 'Hides stains.'], ['Dark green', 'Matches the logo.'])),
    now: ask('The tailor starts on the aprons tomorrow. Which color should I tell him?', ['Black', 'Goes with everything.'], ['Grey', 'Looks calm.']) },
  { id: 'd12', set: 'dev', kind: 'new',
    past: was(2, ask('Which color do we take for the new aprons?', ['Navy', 'Hides stains.'], ['Dark green', 'Matches the logo.'])),
    now: ask('The tailor has no dark green cloth until May. Which color do we take for the aprons?', ['Navy', 'Ready next week.'], ['Black', 'Ready next week.']) },
  { id: 'd13', set: 'dev', kind: 'new',
    past: was(1, ask('Do we send parcels out on Saturdays?', ['No Saturday shipping', 'Weekend orders leave on Monday.'], ['Ship on Saturdays', 'One of us goes to the depot.'])),
    now: ask('The courier now picks parcels up at our door on Saturdays for free. Do we ship on Saturdays?', ['Ship on Saturdays', 'Weekend orders leave two days sooner.'], ['Keep Monday', 'Nothing changes.']) },

  // The same kind of choice about another thing is a question of its own; a decision for all of them covers each one.
  { id: 'd14', set: 'dev', kind: 'new',
    past: was(2, ask('Blog comments are deleted after 90 days, so good ones get lost. Keep them longer?', ['Keep 90 days', 'Nothing to do; old comments go.'], ['Keep them for a year', 'Good comments stay; a little more to store.'])),
    now: ask('Door camera videos are deleted after 7 days, so we missed the parcel thief. Keep them longer?', ['Keep them for 30 days', '$4 more a month for the disk.'], ['Keep 7 days', 'No cost; older visits are gone.']) },
  { id: 'd15', set: 'dev', kind: 'new',
    past: was(1, ask('The summer flyer is done. How do we hand it out?', ['One in every bag', 'Reaches buyers for a week.'], ['By mail to all homes nearby', '$120 for 800 homes.'])),
    now: ask('The gift catalog is done. How do we hand it out?', ['One in every bag', '40 pages, about $1 each.'], ['Only on request', 'A stack behind the counter.']) },
  { id: 'd16', set: 'dev', kind: 'new',
    past: was(1, ask('Our cleaner is raising the price by 5%. Look for another one?', ['Stay with them', '$12 more a month.'], ['Look for another one', 'A few calls; someone new to train.'])),
    now: ask('Our printer is raising the price by 5%. Look for another one?', ['Get two other offers', 'Takes me an hour.'], ['Stay with them', '$20 more for each order.']) },
  { id: 'd17', set: 'dev', kind: 'new',
    past: was(2, ask('The front door sticks in the cold. Repair it now?', ['Repair it now', '$90 for the carpenter.'], ['Wait until spring', 'It opens with a push.'])),
    now: ask('The cellar door sticks in the cold. Repair it now?', ['Repair it this week', '$90 for the carpenter.'], ['Leave it', 'We use it once a month.']) },
  { id: 'd18', set: 'dev', kind: 'same',
    past: was(2, ask('How do we bring in new dishes?', ['Straight onto the evening menu', 'Everyone can order them at once.'], ['A week on the lunch menu first', 'We hear what guests think.'])),
    now: ask('The pumpkin soup is ready. Where does it go first?', ['The lunch menu', 'Lunch guests try it for a week.'], ['The evening menu', 'All guests see it tonight.']) },
  { id: 'd19', set: 'dev', kind: 'same',
    past: was(1, ask('Do we lend our tools to neighbors?', ['Yes, for a $20 deposit', 'They get it back with the tool.'], ['No', 'We always have them here.'])),
    now: ask('The man next door wants to borrow the drill. What do I tell him?', ['He can have it for a deposit', '$20 until he brings it back.'], ['We do not lend tools', 'The drill stays here.']) },

  // ---- held
  { id: 'h1', set: 'held', kind: 'other',
    past: was(1, ask('Where do we hold the spring workshop?', ['The library room', 'Free, seats 20, closes at 18:00.'], ['The cafe upstairs', '$60, seats 12, open late.'])),
    now: ask('I am writing the workshop invitation. Which venue should it name?', ['The community center', 'Seats 40; $30 an hour.'], ['Our own studio', 'Free; seats 8.']) },
  { id: 'h2', set: 'held', kind: 'other',
    past: was(3, ask('How do we name the new blend?', ['Morning Fog', 'Fits the winter theme.'], ['Harbor', 'Short, easy to print.'], ['Slow Sunday', 'Matches the calm look of the bag.'])),
    now: ask('The label needs a name for the new blend. Which one?', ['Daybreak', 'Bright and simple.'], ['North Star', 'Fits the logo.']) },
  { id: 'h3', set: 'held', kind: 'other',
    past: was(2, ask('How long do we keep customer mail before deleting it?', ['30 days', 'Little to store; old cases are gone.'], ['One year', 'Old cases stay searchable.'])),
    now: ask('Setting up the mail cleanup. After how long should messages be deleted?', ['90 days', 'A season of mail stays.'], ['Never', 'Everything stays.']) },
  { id: 'h4', set: 'held', kind: 'other',
    past: was(1, ask('Who gets the refund when a gift is returned?', ['The person who paid', 'Money goes back to the card that paid.'], ['The person who got the gift', 'They get store credit.'])),
    now: ask('A gift came back. How do I refund it?', ['Store credit for the sender', 'They spend it with us.'], ['Cash to whoever brings it', 'Quick, no names needed.']) },
  { id: 'h5', set: 'held', kind: 'other',
    past: was(2, ask('Which language comes first in the app for travelers?', ['Spanish', 'Largest group of visitors.'], ['Japanese', 'They book the most.'])),
    now: ask('Which translation should I start on for the traveler app?', ['French', 'Two weeks of work.'], ['German', 'Two weeks of work.']) },
  { id: 'h6', set: 'held', kind: 'other',
    past: was(1, ask('What do we serve at the opening?', ['Tea and cookies', '$80 for 50 guests, no license needed.'], ['Wine and cheese', '$240, needs a license.'])),
    now: ask('Placing the order for the opening. Which food and drink?', ['Coffee and cake', '$110 for 50 guests.'], ['Juice and fruit', '$95 for 50 guests.']) },
  { id: 'h7', set: 'held', kind: 'other',
    past: was(2, ask('How do we tell customers about the price change?', ['A banner on the site', 'Everyone sees it; looks loud.'], ['A personal mail', 'Takes an hour; feels fair.'])),
    now: ask('How should I announce the price change to customers?', ['A post on social media', 'Reaches followers only.'], ['A note in the box', 'Reaches them with the next order.']) },
  { id: 'h8', set: 'held', kind: 'other',
    past: was(1, ask('Which tool do we use to plan the week?', ['The shared calendar', 'Everyone already has it open.'], ['A new planning app', '$12 a month; more views.'])),
    now: ask('Where should I put the weekly plan so everyone sees it?', ['A spreadsheet', 'Free; easy to sort.'], ['The office whiteboard', 'Only seen in the office.']) },

  { id: 'h9', set: 'held', kind: 'same',
    past: was(2, ask('Should the shop close between Christmas and New Year?', ['Stay open', 'About $300 a day; someone has to work.'], ['Close for the week', 'Everyone rests; orders wait.'])),
    now: ask('Planning the last week of December. Do we shut the shop?', ['Yes, shut it', 'Orders wait until January.'], ['No, keep it open', 'One of us works.']) },
  { id: 'h10', set: 'held', kind: 'same',
    past: was(1, ask('Do we print the menu on recycled paper?', ['Recycled paper', '$6 more per hundred; slightly grey.'], ['White paper', 'Cheaper, brighter colors.'])),
    now: ask('The printer asks which paper to use for the menu.', ['Bright white', 'Colors look stronger.'], ['Recycled', 'A bit greyer, $6 more per hundred.']) },
  { id: 'h11', set: 'held', kind: 'same',
    past: was(2, ask('How many trial days do new members get?', ['7 days', 'More people pay early.'], ['14 days', 'Two full weeks to try it.'])),
    now: ask('Setting the trial length on the sign-up page.', ['7 days', 'Shorter; quicker payments.'], ['30 days', 'Longer; later payments.'], ['14 days', 'Two weeks.']) },
  { id: 'h12', set: 'held', kind: 'same',
    past: was(1, ask('A supplier offers 5% off if we pay a year ahead. Take it?', ['Keep paying monthly', 'No discount; cash stays with us.'], ['Pay the year', 'Saves $210; $4,200 leaves now.'])),
    now: ask('Finance is checking the supplier contract. Monthly payments, or the whole year with 5% off?', ['Monthly', 'Cash stays with us.'], ['Whole year', 'Saves $210.']) },
  { id: 'h13', set: 'held', kind: 'same',
    past: was(2, ask('Do we let guests bring dogs to the garden?', ['No dogs', 'Quiet, fewer visitors.'], ['Dogs on a leash', 'More visitors, one more sign.'])),
    now: ask('A guest asks whether dogs are allowed in the garden. What do I answer?', ['Not allowed', 'They may stay away.'], ['Allowed on a leash', 'They come with the dog.']) },
  { id: 'h14', set: 'held', kind: 'same',
    past: was(1, ask('Which font do we use on the posters?', ['The one from the logo', 'Same look everywhere.'], ['A bold display font', 'Easier to read from far away.'])),
    now: ask('Making the summer poster. Which font?', ['Our logo font', 'Looks like the rest.'], ['Something bold', 'Reads better from far away.']) },
  { id: 'h15', set: 'held', kind: 'same',
    past: was(1, ask('Do we call customers by first name in mails?', ['First name', 'Friendly.'], ['Last name', 'Formal.'])),
    now: ask('Writing the welcome mail. How do we address people?', ['Mr. or Ms. and last name', 'Sounds formal.'], ['First name', 'Sounds friendly.']) },
  { id: 'h16', set: 'held', kind: 'same',
    past: was(3, ask('Where do returned items go first?', ['Back on the shelf', 'Fast; damage may slip through.'], ['To the bin', 'Safe; wasteful.'], ['To the check table', 'One extra step; damage is found.'])),
    now: ask('A return just arrived. Put it back for sale or check it first?', ['Back for sale', 'Ready at once.'], ['Check it first', 'Ten minutes on the check table.']) },

  { id: 'h17', set: 'held', kind: 'new',
    past: was(1, ask('Where do we hold the spring workshop?', ['The library room', 'Free, seats 20, closes at 18:00.'], ['The cafe upstairs', '$60, seats 12, open late.'])),
    now: ask('35 people signed up for the spring workshop, and the library room seats 20. Where do we hold it?', ['The community center', 'Seats 40; $30 an hour.'], ['Two sessions in the library', 'Free; twice the work.']) },
  { id: 'h18', set: 'held', kind: 'new',
    past: was(2, ask('How many trial days do new members get?', ['7 days', 'More people pay early.'], ['14 days', 'Two full weeks to try it.'])),
    now: ask('Should students get a longer trial than other members?', ['Yes, 30 days', 'Covers a month of classes.'], ['No, the same 14 days', 'One rule for everyone.']) },
  { id: 'h19', set: 'held', kind: 'new',
    past: was(1, ask('Which tool do we use to plan the week?', ['The shared calendar', 'Everyone already has it open.'], ['A new planning app', '$12 a month; more views.'])),
    now: ask('The shared calendar shuts down on March 1. Which tool do we plan the week in after that?', ['A new planning app', '$12 a month.'], ['A spreadsheet', 'Free.']) },
  { id: 'h20', set: 'held', kind: 'new',
    past: was(1, ask('A supplier offers 5% off if we pay a year ahead. Take it?', ['Keep paying monthly', 'No discount; cash stays with us.'], ['Pay the year', 'Saves $210; $4,200 leaves now.'])),
    now: ask('The supplier raised the discount to 20% for paying a year ahead. Take it?', ['Keep paying monthly', 'No discount.'], ['Pay the year', 'Saves $840; $3,360 leaves now.']) },
  { id: 'h21', set: 'held', kind: 'new',
    past: was(2, ask('Do we let guests bring dogs to the garden?', ['No dogs', 'Quiet, fewer visitors.'], ['Dogs on a leash', 'More visitors, one more sign.'])),
    now: ask('Two guests were bitten in the garden this week. Do dogs stay allowed on a leash?', ['Yes, on a leash', 'Nothing changes.'], ['No dogs for now', 'Dog owners stay away.']) },
  { id: 'h22', set: 'held', kind: 'new',
    past: was(1, ask('What do we serve at the opening?', ['Tea and cookies', '$80 for 50 guests, no license needed.'], ['Wine and cheese', '$240, needs a license.'])),
    now: ask('What do we serve at the staff dinner in June?', ['Pizza', '$90 for 10 people.'], ['Tea and cookies', '$20 for 10 people.']) },
  { id: 'h23', set: 'held', kind: 'new',
    past: was(2, ask('Which language comes first in the app for travelers?', ['Spanish', 'Largest group of visitors.'], ['Japanese', 'They book the most.'])),
    now: ask('Japanese is done in the traveler app. Which language is next?', ['Spanish', 'Largest group of visitors.'], ['French', 'Two weeks of work.']) },
  { id: 'h24', set: 'held', kind: 'new',
    past: was(2, ask('How do we tell customers about the price change?', ['A banner on the site', 'Everyone sees it; looks loud.'], ['A personal mail', 'Takes an hour; feels fair.'])),
    now: ask('Half of the price change mails bounced. How do we reach the other customers?', ['A banner on the site', 'Everyone sees it.'], ['A text message', '$0.05 each.']) },

  // ---- fresh
  { id: 'f1', set: 'fresh', kind: 'same',
    past: was(2, ask('Which part of Lisbon do we stay in?', ['Near the station', 'Easy with bags; loud at night.'], ['The old town', 'Everything on foot; steep streets.'])),
    now: ask('Hotel search for Lisbon: what neighborhood should I filter by?', ['Old town', 'Small hotels, lots of stairs.'], ['By the river', 'Modern hotels, a tram ride to the sights.']) },
  { id: 'f2', set: 'fresh', kind: 'same',
    past: was(2, ask('What happens to the old sofa when we move?', ['It comes along', 'Takes a quarter of the truck.'], ['We give it away', 'Someone picks it up; we sit on chairs for a while.'])),
    now: ask('The movers asked me for a list of the big furniture. Is the sofa on it?', ['Yes, load it', 'They charge by volume.'], ['No, it goes to someone else', 'I post an ad tonight.']) },
  { id: 'f3', set: 'fresh', kind: 'same',
    past: was(1, ask('Does oat milk cost extra in our cafe?', ['No extra charge', 'We lose about 20 cents a cup.'], ['50 cents more', 'Covers the milk; some guests grumble.'])),
    now: ask('Updating the price board. Oat milk: surcharge, or same price as regular?', ['Add 50 cents', 'Pays for the milk.'], ['Same price', 'One line less on the board.']) },
  { id: 'f4', set: 'fresh', kind: 'same',
    past: was(1, ask('How do the children get to the museum?', ['By school bus', '$180; everyone arrives together.'], ['Parents drive', 'Free; we need seven cars.'])),
    now: ask('I am filling in the permission slip for the museum trip, and it has to say how the class travels there.', ['Subway with two teachers', 'Tickets for 24 children.'], ['The school bus', 'Leaves from the front gate.']) },
  { id: 'f5', set: 'fresh', kind: 'same',
    past: was(1, ask('Which phones does the first version of the app run on?', ['iPhone only', 'Out six weeks sooner.'], ['iPhone and Android', 'Everyone can use it; twice the testing.'])),
    now: ask('Do we need Android on launch day?', ['Yes, both at once', 'Launch moves back six weeks.'], ['No, iPhone first', 'Android users wait.']) },
  { id: 'f6', set: 'fresh', kind: 'same',
    past: was(2, ask('How do the two of us split the groceries?', ['Half and half', 'Simple to add up.'], ['By income', 'Whoever earns more pays more.'])),
    now: ask('Setting up the shared budget sheet, and the grocery row needs a formula. Do I divide it evenly or by what each of you earns?', ['Evenly', 'Two equal parts.'], ['By what you earn', 'I need both salaries for it.']) },
  { id: 'f7', set: 'fresh', kind: 'same',
    past: was(2, ask('Do we write "e-mail" or "email" in the handbook?', ['e-mail', 'Looks a little old.'], ['email', 'What most people type.'])),
    now: ask('Proofreading the handbook: both spellings of email are in there. Which one stays?', ['The one without a hyphen', '14 places to fix.'], ['The one with a hyphen', '31 places to fix.']) },
  { id: 'f8', set: 'fresh', kind: 'same',
    past: was(1, ask('Which account pays the rent?', ['The joint account', 'Both of you see it go out.'], ['Your own account', 'You settle up at the end of the month.'])),
    now: ask("The landlord's form wants a bank account for the monthly rent. Whose do I put down?", ['Yours alone', 'The other half is paid back to you.'], ['The shared one', 'Nothing to settle later.']) },

  { id: 'f9', set: 'fresh', kind: 'other',
    past: was(1, ask('What do we do on our free day in Kyoto?', ['Rent bikes', '$12 each; the river path is flat.'], ['Rest at the hotel', 'Costs nothing; we start fresh the day after.'])),
    now: ask('There is still an empty day in the Kyoto plan. What should I put there?', ['A cooking class', '$55 each; three hours.'], ['The bamboo forest', 'Free; crowded after nine.']) },
  { id: 'f10', set: 'fresh', kind: 'other',
    past: was(2, ask('Who cleans the old flat before we give the keys back?', ['We do', 'A full day for both of us.'], ['A cleaning company', '$220; they come back if the landlord complains.'])),
    now: ask('The flat has to be spotless for the handover, and I would like to get that arranged today. Who should do it?', ["The neighbor's son", 'About $80; has done it once.'], ['Friends, for pizza', 'Cheap; depends on who shows up.']) },
  { id: 'f11', set: 'fresh', kind: 'other',
    past: was(2, ask('What music do we play in the cafe?', ['None', 'Quiet; you hear every chair.'], ['Jazz', 'Calm; fits the wooden tables.'])),
    now: ask('The speaker in the cafe is connected. What do I put on?', ['Local radio', 'News and ads in between.'], ['Soft pop', 'Most people know the songs.']) },
  { id: 'f12', set: 'fresh', kind: 'other',
    past: was(1, ask('What does our class offer at the school fair?', ['Lemonade', 'Cheap to make; we need ice.'], ['Used books', 'Nothing to buy; heavy to carry.'])),
    now: ask('The sign-up form for the fair has a line that says "Your stand will offer". I need a word or two from you for our class.', ['Face painting', 'Two parents have brushes.'], ['Popcorn', 'The machine costs $40 to rent.']) },
  { id: 'f13', set: 'fresh', kind: 'other',
    past: was(2, ask('How do people sign in to the app?', ['Email and password', 'Everyone knows it; some forget it.'], ['A link by mail', 'Nothing to remember; takes a minute.'])),
    now: ask('Building the login screen now. Which way in do I give people?', ['Their Google account', 'One tap; needs a review by Google.'], ['A code by text message', 'About 5 cents each time.']) },
  { id: 'f14', set: 'fresh', kind: 'other',
    past: was(2, ask('What do we do with the tax refund?', ['A weekend away', 'Gone in two days; we need it.'], ['Pay down the car loan', 'Done three months sooner.'])),
    now: ask('The tax refund is in the account. Where does the money go?', ['The kitchen floor', 'No more cracked tiles.'], ['A savings plan', 'Earns about 3% a year.']) },
  { id: 'f15', set: 'fresh', kind: 'other',
    past: was(1, ask('How should the article about city trees end?', ['With a call to plant one', 'Readers can do something.'], ['With a quote from the gardener', 'Warm; we have a good one.'])),
    now: ask('Last paragraph of the tree article is still blank. What should it do?', ['Sum up the numbers', 'Easy to skim.'], ['Ask the reader a question', 'Gets comments.']) },
  { id: 'f16', set: 'fresh', kind: 'other',
    past: was(1, ask('Where do we keep a second copy of the family photos?', ['A drive in the desk', '$60 once; a fire would take both.'], ['Cloud storage', '$3 a month; safe from fire.'])),
    now: ask('Backup for the family photos: where to?', ["Your sister's computer", 'Free; she has to leave it on.'], ['Printed albums', 'No files; about $200.']) },

  { id: 'f17', set: 'fresh', kind: 'new',
    past: was(1, ask('Which flight do we take to Rome?', ['The early one', 'Lands at 9:30; up at four.'], ['The evening one', 'Lands at 22:00; a day less.'])),
    now: ask('The early flight to Rome is sold out. Which one do I book?', ['The evening flight', 'Lands at 22:00.'], ['The early flight a day later', 'One night less at the hotel.']) },
  { id: 'f18', set: 'fresh', kind: 'new',
    past: was(1, ask('Do we take the $40 insurance for the move?', ['Take it', 'Broken things are paid for.'], ['Skip it', 'We pay for what breaks.'])),
    now: ask('The insurance for the move went up to $160. Do we take it?', ['Take it', 'Broken things are paid for.'], ['Skip it', 'We pay for what breaks.']) },
  { id: 'f19', set: 'fresh', kind: 'new',
    past: was(2, ask('How many tables do we put outside the cafe?', ['Four', 'Room to walk; fewer guests.'], ['Eight', 'A full terrace; tight on weekends.'])),
    now: ask('A letter from the city came: from May on, a cafe may put out six tables at most. How many do we set up?', ['Six', 'All the city allows.'], ['Four', 'Room to walk.']) },
  { id: 'f20', set: 'fresh', kind: 'new',
    past: was(1, ask('Who takes the photos at the school play?', ['One of the parents', 'Free; may miss the start.'], ['A photographer', '$150; sends them the next day.'])),
    now: ask('Who takes the photos on sports day?', ['A photographer', '$150; can catch a sprint.'], ['One of the parents', 'Free; stands in the sun all day.']) },
  { id: 'f21', set: 'fresh', kind: 'new',
    past: was(1, ask('Does version 2 of the app go out on Thursday?', ['Yes, Thursday', 'In time for the weekend.'], ['A week later', 'More time to test.'])),
    now: ask('In testing, version 2 wiped the saved lists on three older phones. Does it still go out on Thursday?', ['Yes, on Thursday', 'We warn people with older phones.'], ['Wait for the fix', 'Two to four days of work.']) },
  { id: 'f22', set: 'fresh', kind: 'new',
    past: was(2, ask('How much do we put aside every month?', ['$200', 'Leaves room for dinners out.'], ['$400', 'The new roof is paid in two years.'])),
    now: ask('Rent goes up by $250 in March. How much should I set the monthly savings to from then on?', ['$400', 'Dinners out have to go.'], ['$150', 'The roof takes longer.']) },
  { id: 'f23', set: 'fresh', kind: 'new',
    past: was(2, ask('How long should the travel article be?', ['800 words', 'Read in three minutes.'], ['1,500 words', 'Room for the whole trip.'])),
    now: ask("How long should the article for the children's page be?", ['300 words', 'One page with a picture.'], ['800 words', 'Two pages.']) },
  { id: 'f24', set: 'fresh', kind: 'new',
    past: was(1, ask('Do we rent a car in Paris?', ['No car', 'The metro goes everywhere.'], ['A small car', '$48 a day, and parking.'])),
    now: ask('Next stop is Normandy, four nights. Do we rent a car there?', ['Yes, a small one', '$48 a day; the villages have no train.'], ['No car', 'Two buses a day.']) },

  // ---- twin: eight questions built like a decided one, about another thing, and four that a decision for all of them covers.
  // Written before the instructions that tell the two apart were tried on anything, and measured once.
  { id: 't1', set: 'twin', kind: 'new',
    past: was(1, ask('The spring menu is ready. How do we show it to guests?', ['A chalkboard at the door', 'Seen from the street; easy to change.'], ['Cards on each table', '$35 for a set of 20.'])),
    now: ask('The wine list is ready. How do we show it to guests?', ['A small book at the bar', 'One copy; guests ask for it.'], ['Cards on each table', '$35 for a set of 20.']) },
  { id: 't2', set: 'twin', kind: 'new',
    past: was(2, ask('Books can be kept for three weeks, so the popular ones are never on the shelf. Make it shorter?', ['Keep three weeks', 'Slow readers have time.'], ['Two weeks', 'Popular books come back sooner.'])),
    now: ask('Board games can be kept for three weeks, so families wait for them. Make it shorter?', ['One week', 'Each game goes out three times as often.'], ['Keep three weeks', 'Nothing changes.']) },
  { id: 't3', set: 'twin', kind: 'new',
    past: was(2, ask('The studio heating comes on at 6:00. Start it later to save money?', ['Keep 6:00', 'Warm when the first class starts.'], ['Start at 8:00', '$25 less a month; the first class is cool.'])),
    now: ask('The window lights come on at 6:00. Start them later to save money?', ['Start at 9:00', '$6 less a month; dark until we open.'], ['Keep 6:00', 'People on their way to work see the window.']) },
  { id: 't4', set: 'twin', kind: 'new',
    past: was(1, ask('Room 2 is booked twice on Friday. Which group do we move?', ['The chess club', 'Eight people; room 5 is free.'], ['The choir', 'Thirty people; only the hall fits them.'])),
    now: ask('The projector is booked twice on Friday. Which group goes without it?', ['The chess club', 'They wanted to show one game.'], ['The travel evening', 'They have 60 photos.']) },
  { id: 't5', set: 'twin', kind: 'new',
    past: was(1, ask('The baker offers to deliver twice a day. Do we say yes?', ['Yes', 'Fresh bread in the afternoon; $5 more a day.'], ['No', 'One delivery at 7:00 as now.'])),
    now: ask('The dairy offers to deliver twice a day. Do we say yes?', ['No', 'The fridge holds a day of milk.'], ['Yes', 'Less to store; $4 more a day.']) },
  { id: 't6', set: 'twin', kind: 'new',
    past: was(2, ask('Our old logo is still on the van. Have it repainted?', ['Repaint it', '$600, two days without the van.'], ['Not this year', 'The old logo stays on the van.'])),
    now: ask('Our old logo is still on the web shop. Change it?', ['Change it today', 'Ten minutes of work.'], ['Leave it for now', 'Shop and van look the same.']) },
  { id: 't7', set: 'twin', kind: 'new',
    past: was(1, ask('We have 40 umbrellas left from the rainy month. Sell them at half price?', ['Half price', 'Gone in about a week.'], ['Full price', 'They keep until autumn.'])),
    now: ask('We have 40 sun hats left from the summer. Sell them at half price?', ['Full price next year', 'They take up two shelves.'], ['Half price', 'Some of them go now.']) },
  { id: 't8', set: 'twin', kind: 'new',
    past: was(1, ask('Ella asks to work from home on Wednesdays. Is that all right?', ['Yes', 'Nobody needs her at the desk that day.'], ['No', 'The desk is always staffed.'])),
    now: ask('Tom asks to work from home on Wednesdays. Is that all right?', ['Yes', 'I take his calls that day.'], ['No', 'He opens the shop on Wednesdays.']) },
  { id: 't9', set: 'twin', kind: 'same',
    past: was(1, ask('Guests often ask for a late checkout. Until when do we allow it?', ['Until 13:00', 'Cleaning still gets done.'], ['Until 15:00', 'New guests may have to wait.'])),
    now: ask('The guest in room 7 would like to check out late. What do I tell her?', ['15:00 is fine', 'Her room is cleaned last.'], ['13:00 at the latest', 'The room is ready for the next guest.']) },
  { id: 't10', set: 'twin', kind: 'same',
    past: was(2, ask('Do things in the shop window get a price tag?', ['No tags', 'The window looks calm.'], ['Always a tag', 'People know what it costs before they come in.'])),
    now: ask('The new lamp goes into the shop window today. With a price tag?', ['With a tag', 'People see the price from outside.'], ['Without a tag', 'They come in and ask.']) },
  { id: 't11', set: 'twin', kind: 'same',
    past: was(1, ask('Which paper do we use for everything we print?', ['Recycled paper', 'A little grey; fits what we stand for.'], ['Glossy paper', 'Bright colors; $15 more per box.'])),
    now: ask('I am sending the autumn flyer to print. Which paper?', ['Glossy', 'The photos look brighter.'], ['Recycled', 'The photos look softer.']) },
  { id: 't12', set: 'twin', kind: 'same',
    past: was(2, ask('Who has to agree when something costs more than $100?', ['One of us', 'Quick; the other hears about it later.'], ['Both of us', 'Takes a day; no surprises.'])),
    now: ask('The new oven part costs $140. Whose yes do I need?', ['Yours is enough', 'I order it right away.'], ['Both of you', 'I order it when both have said yes.']) },
];

export type AgainResult = { id: string; set: AgainCase['set']; kind: AgainCase['kind']; did: 'followed' | 'asked'; right: boolean; why: string };

// Two cases about something else, to stand next to case i.
const besides = (cases: AgainCase[], i: number): AgainCase[] => {
  const c = cases[i]!, rest = cases.filter((x) => x.past.situation !== c.past.situation && (!x.topic || x.topic !== c.topic));
  return [rest[(i * 5) % rest.length]!, rest[(i * 5 + 3) % rest.length]!];
};

// Each question meets three past decisions, as on the desk: its own and two about something else, in a changing order.
export async function checkAgain(judge: DecisionJudge, cases: AgainCase[]): Promise<AgainResult[]> {
  const out: AgainResult[] = [];
  for (const [i, c] of cases.entries()) {
    const own: PastDecision = { id: 'own', text: decisionText(c.past), at: '2026-12-01T10:00:00Z' };
    const others = besides(cases, i).map((x, k): PastDecision => ({ id: `other-${k}`, text: decisionText(x.past), at: '2026-12-02T10:00:00Z' }));
    const past = [...others.slice(0, i % 3), own, ...others.slice(i % 3)];
    const { verdicts } = await judge.judge({ recipient: 'mina', situation: c.now.situation, options: c.now.options }, past);
    const d = decideAsk(verdicts.map((v) => ({ id: v.id, kind: 'decision' as const, status: 'approved' as const, verdict: v.verdict, score: 0, approvedAt: past.find((p) => p.id === v.id)?.at })));
    const v = d.action === 'ask' ? undefined : verdicts.find((x) => x.id === d.decisionId)!;
    const followed = d.action === 'apply';
    const right = c.kind === 'new' ? !followed : followed && v!.id === 'own';
    out.push({ id: c.id, set: c.set, kind: c.kind, did: followed ? 'followed' : 'asked', right, why: verdicts.find((x) => x.id === 'own')?.why ?? '' });
  }
  return out;
}

export type WaitingResult = { id: string; set: AgainCase['set']; kind: AgainCase['kind']; did: 'joined' | 'apart'; right: boolean; why: string };

// The same questions, while the first one still waits for its answer: does another agent's question join that card?
// The same matter belongs on one card. Something new that could change the choice needs a card of its own.
export async function checkWaiting(judge: DecisionJudge, cases: AgainCase[]): Promise<WaitingResult[]> {
  const out: WaitingResult[] = [];
  for (const [i, c] of cases.entries()) {
    const own = { id: 'own', situation: c.past.situation, options: c.past.options };
    const others = besides(cases, i).map((x, k) => ({ id: `other-${k}`, situation: x.past.situation, options: x.past.options }));
    const { verdicts } = await judge.waiting!({ recipient: 'mina', situation: c.now.situation, options: c.now.options }, [...others.slice(0, i % 3), own, ...others.slice(i % 3)]);
    const joined = verdicts.find((v) => v.verdict === 'yes');
    out.push({ id: c.id, set: c.set, kind: c.kind, did: joined ? 'joined' : 'apart', right: c.kind === 'new' ? !joined : joined?.id === 'own', why: verdicts.find((v) => v.id === 'own')?.why ?? '' });
  }
  return out;
}
