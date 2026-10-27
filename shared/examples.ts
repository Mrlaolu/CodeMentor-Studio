import type { Example } from './types';

export const examples: Example[] = [
  {
    id: 'hello-cpp', name: 'C++ 起步', subtitle: '输入、变量与标准输出',
    files: { 'main.cpp': '#include <iostream>\n\nint main() {\n    int a, b;\n    std::cin >> a >> b;\n    std::cout << a + b << "\\n";\n    return 0;\n}\n' },
    input: '12 30\n', output: '42\n', statement: '读入两个整数 a 和 b，输出它们的和。输入示例为 12 30，输出为 42。可以修改下方标准输入，探索不同数据。', skills: ['标准输入输出', '变量', '算术运算'],
  },
  {
    id: 'hello-c', name: 'C 语言起步', subtitle: '用 scanf 与 printf 处理输入',
    files: { 'main.c': '#include <stdio.h>\n\nint main(void) {\n    int n;\n    if (scanf("%d", &n) != 1) return 1;\n    printf("%d\\n", n * n);\n    return 0;\n}\n' },
    input: '7\n', output: '49\n', statement: '读入一个整数 n，输出 n 的平方。尝试正数、0 和负数。', skills: ['C 标准库', '输入校验'],
  },
  {
    id: 'bfs', name: 'BFS 最短路', subtitle: '多文件工程 · 图与队列',
    files: {
      'main.cpp': '#include <iostream>\n#include "graph.h"\n\nint main() {\n    int n, m;\n    if (!(std::cin >> n >> m) || n < 1 || n > 10000 || m < 0) return 1;\n    std::vector<std::vector<int>> graph(n);\n    for (int i = 0; i < m; ++i) {\n        int a, b;\n        if (!(std::cin >> a >> b) || a < 0 || a >= n || b < 0 || b >= n) return 1;\n        graph[a].push_back(b);\n        graph[b].push_back(a);\n    }\n    auto distance = shortest_paths(graph, 0);\n    for (int i = 0; i < n; ++i)\n        std::cout << distance[i] << (i + 1 == n ? "\\n" : " ");\n    return 0;\n}\n',
      'graph.h': '#pragma once\n#include <vector>\n\nstd::vector<int> shortest_paths(const std::vector<std::vector<int>>& graph, int start);\n',
      'graph.cpp': '#include "graph.h"\n#include <queue>\n\nstd::vector<int> shortest_paths(const std::vector<std::vector<int>>& graph, int start) {\n    std::vector<int> distance(graph.size(), -1);\n    std::queue<int> pending;\n    distance[start] = 0;\n    pending.push(start);\n    while (!pending.empty()) {\n        int current = pending.front();\n        pending.pop();\n        for (int next : graph[current]) {\n            if (distance[next] == -1) {\n                distance[next] = distance[current] + 1;\n                pending.push(next);\n            }\n        }\n    }\n    return distance;\n}\n',
    },
    input: '5 5\n0 1\n0 2\n1 3\n2 3\n3 4\n', output: '0 1 1 2 3\n',
    statement: '给定无向无权图，输出从顶点 0 到所有顶点的最短距离。不可达顶点为 -1。首行为顶点数 n 和边数 m，后续 m 行为边的两个端点（编号从 0 开始）。此工程包含 main.cpp、graph.cpp 和 graph.h，请使用“整个工程”模式。',
    skills: ['广度优先搜索', '队列', '访问标记', '多文件链接'],
  },
];
