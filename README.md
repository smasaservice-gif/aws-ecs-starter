# AWS + ECS Fargate Starter (Cursor-ready)

This repo scaffolds the **foundational AWS pieces** to deploy a container from GitHub (via Cursor) into **ECS on Fargate** behind an **Application Load Balancer**.

## What you get
- VPC (2 AZs, 1 NAT), ECS Cluster, Fargate Service behind ALB
- ECR repo (`myapp`) with image scan on push
- CloudWatch log group (`/ecs/myapp`)
- Task & execution roles
- (Optional) **GitHub OIDC** provider + **deploy role** locked to your repo/branch
- GitHub Actions workflow that:
  - Builds & pushes your Docker image to ECR
  - Finds your current task definition, swaps the image, registers a new revision
  - Updates the ECS service and waits for stability

## 0) Prereqs
- AWS account + AWS CLI logged in: `aws sts get-caller-identity`
- Node 20+ & npm
- CDK installed: `npm i -g aws-cdk`
- GitHub repo (Cursor will push changes)

## 1) Deploy infra with CDK
```bash
cd infra/cdk
npm install
# Deploy with OIDC role enabled (recommended). Provide your GitHub owner/repo/branch:
cdk deploy EcsFargateStarter \
  -c GitHubOwner=<OWNER> \
  -c GitHubRepo=<REPO> \
  -c GitHubBranch=main \
  -c CreateOidcRole=true
```

> Outputs include: **LoadBalancerDNS**, **ClusterName**, **ServiceName**, **ContainerName**, **EcrRepositoryUri**, **TaskDefinitionFamily**, **GitHubDeployRoleArn**.

If you don’t want CDK to create the OIDC role, set `-c CreateOidcRole=false` and create it manually.

## 2) Push this app and wire GitHub Actions
- Commit/push this scaffold to your GitHub repo.
- Open `.github/workflows/deploy.yml` and set:
  - `ROLE_TO_ASSUME_ARN` → the **GitHubDeployRoleArn** output (or your own OIDC role ARN)
  - `AWS_REGION` if not `af-south-1`
  - `ECS_CLUSTER` & `ECS_SERVICE` from CDK outputs
  - `CONTAINER_NAME` should stay `myapp` unless you changed it

## 3) First deploy
On the first deploy, ECR will be empty. After pushing to `main`, the action will:
- Build `:SHA7` image and push
- Clone current task definition, swap image → register new revision
- Update service to use the new revision
- Wait until stable

**Grab the app URL**: use the `LoadBalancerDNS` output (HTTP on port 80).

## 4) Local dev (Cursor)
```bash
npm install
npm start
# or Docker:
docker build -t myapp:dev .
docker run -p 3000:3000 myapp:dev
```

## Notes
- Region defaults to **af-south-1** (Cape Town). Change in CDK `bin/app.ts` or via env.
- NAT gateways cost money. For very low cost, consider App Runner or no-NAT designs later.
- Lock IAM permissions further in production (scope resources, avoid wildcards).
