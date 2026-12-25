/** Only `rules.ts` may import this file: the client bundle is public and must not contain the answers. */
export interface Question {
  prompt: string
  /** The first choice is the correct one. The room shuffles them for each match. */
  choices: [string, string, string, string]
}

export const QUESTIONS: Question[] = [
  { prompt: 'Which planet has the shortest day?', choices: ['Jupiter', 'Earth', 'Mars', 'Venus'] },
  { prompt: 'How many strings does a standard violin have?', choices: ['Four', 'Five', 'Six', 'Eight'] },
  { prompt: 'Which metal is liquid at room temperature?', choices: ['Mercury', 'Tin', 'Zinc', 'Lead'] },
  { prompt: 'What is the smallest prime number?', choices: ['2', '1', '3', '0'] },
  { prompt: 'Which ocean is the largest?', choices: ['Pacific', 'Atlantic', 'Indian', 'Arctic'] },
  { prompt: 'What do bees collect to make honey?', choices: ['Nectar', 'Sap', 'Dew', 'Resin'] },
  { prompt: 'How many sides does a heptagon have?', choices: ['Seven', 'Six', 'Eight', 'Nine'] },
  { prompt: 'Which animal is the tallest?', choices: ['Giraffe', 'Elephant', 'Ostrich', 'Camel'] },
  { prompt: 'Which gas do plants take in to grow?', choices: ['Carbon dioxide', 'Helium', 'Nitrogen', 'Hydrogen'] },
  { prompt: 'In which city is the Colosseum?', choices: ['Rome', 'Athens', 'Cairo', 'Madrid'] },
]
