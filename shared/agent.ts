/** The part of docs/flow-file.md that also holds outside this project. */
export function formatGuide(guide: string): string {
  const text = guide.replaceAll('\r\n', '\n')
  return text.slice(text.indexOf('## Example'))
}

/** A prompt for an AI agent that works in another project, so it holds everything the agent needs. `guide` is docs/flow-file.md. */
export function agentPrompt({ guide, origin, goal }: { guide: string; origin: string; goal: string }): string {
  const scenario = goal.trim()
    ? `Test this scenario:\n\n${goal.trim()}`
    : 'Test the main path through this API: the steps a real user or client takes from start to finish, such as logging in, creating something, moving it through its statuses, and reading back the result.'
  return `# Task: write a Flowprobe flow for this project

Flowprobe is a visual API tester. A flow is a set of HTTP requests that run in order, check the responses, and pass values such as tokens and ids from one request to the next. Read this project's code and write a flow that tests how its API really behaves.

${scenario}

## Steps

1. Read the code before you write anything: routes, request validation, authentication, and the business logic behind each step, such as statuses, permissions and required order. Use an OpenAPI or Postman file if there is one, but when it disagrees with the code, follow the code.
2. Plan the order of the requests from that logic. Add a branch for the important rules that should be refused, such as a missing token or a step taken too early, and check for the error status the code returns.
3. Write \`flow.json\` in the root of this project, in the format below. Do not change any other file. If \`flow.json\` already exists, choose another name.
4. Set \`baseUrl\` to the address this project uses in development. Never copy passwords, keys or tokens from \`.env\` or other files. Add them as empty secret variables and tell me where to find each value.
5. Only change or delete data that the flow itself created. Use \`{{$guid}}\` or \`{{$timestamp}}\` in values that must be unique, so the flow can run again.
6. Check the file. This sends no requests to the API:

   \`\`\`
   curl -s -X POST ${origin}/api/flow-validate -H "Content-Type: application/json" --data-binary "@flow.json"
   \`\`\`

   Fix the file until \`errors\` is empty. If Flowprobe cannot be reached, check the file against the rules below and tell me that it was not validated.
7. Do not run the flow or call the API. Finish with a short summary: the steps it tests, the variables I must set, and anything you were not sure about.

I will open the file in Flowprobe with **Import → Flow file**.

# The flow file format

${formatGuide(guide)}`
}
