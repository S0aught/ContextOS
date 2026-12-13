export const extensions = ['csv', 'txt', 'md', 'pdf', 'docx', 'xlsx', 'pptx', 'png', 'jpg', 'jpeg']
export const pickChannel = 'resources:pick'

export interface SelectedFile {
  kind: 'file'
  label: string
  path: string
}

export interface ContextAPI {
  pickResources(kind: 'file'): Promise<SelectedFile[]>
}
